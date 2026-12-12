# Agent spending vault

A script-locked wallet holding ADA or one native token. A human **owner** sets the rules; an AI **agent** can pay out only within them. The chain enforces the rules, so the agent's key (and the HTTP endpoint that uses it) can never move more than the rules allow.

Source: `on-chain/validators/vault.ak`, `on-chain/lib/merkle.ak`. Off-chain: `off-chain/src/vault.ts`, `merkle.ts`, `server.ts`, `vault-cli.ts`.

## Actors
- **Owner**: creates the vault, changes its rules, withdraws. Signs with their own key, never given to the endpoint.
- **Agent**: a throwaway key held by the endpoint. Can only call `AgentSpend`.
- **Settings admin**: whoever launched the contracts-library Settings instance. Flips `pause_protocol`, the global kill switch.

## State (inline datum of the vault UTxO)
| Field | Meaning |
|---|---|
| `owner`, `agent` | payment key hashes |
| `daily_cap` | lovelace the agent may send per UTC day |
| `window_day`, `spent` | UTC day index (POSIX ms / 86,400,000) and lovelace spent in it |
| `allowlist_root` | Merkle root of allowed recipient addresses |
| `expiry` | POSIX ms; agent spends must end before it |
| `fees_due` | owed to the fee collector, in the vault's asset |
| `asset_policy`, `asset_name` | the token the vault pays in; both empty for ADA |

The validator is parameterised by the Settings NFT (`settings_policy`, `settings_token_name`), the fee collector's key hash (`fee_collector`) and the fee rate in basis points (`fee_bps`, 100 = 1%). All vaults for one deployment share a script address, so a vault is identified by its datum (clients filter by `owner` and `agent`).

## Redeemers
- `AgentSpend { recipient, amount, proof }`
- `OwnerAction`
- `CollectFees`

## Assets
`daily_cap`, `spent`, `amount` and `fees_due` are counted in the smallest unit of the vault's asset. For an ADA vault "amount" below means lovelace. For a token vault it means that token: the vault may hold only ADA and that token, its ADA may not go down, and the sender of a payment or payout supplies the ADA the new output needs. The asset cannot be changed while a fee of 1 unit of payout size or more is carried over.

## Invariants for `AgentSpend` (all must hold)
1. The agent signed.
2. Settings `pause_protocol` is false (Settings UTxO read as a reference input).
3. Validity range is finite, its upper bound is at or before `expiry`, and the day of its lower bound is not before `window_day`.
4. The recipient is in the Merkle tree (`proof`) and is not the vault itself.
5. `amount > 0`; the day's total after this spend is at most `daily_cap`. On a later day than `window_day` the counter restarts from 0.
6. Exactly one input at the vault address in the transaction (no double satisfaction).
7. Exactly one output at the vault address, carrying a datum equal to the old one except `window_day = day`, `spent = new total` and `fees_due = old + amount * fee_bps / 10000` (rounded down); only the vault's asset; it holds `amount` less of that asset than the input did, and at least the new `fees_due`. The old `fees_due` must not be negative. The fee does not count against the daily cap.
8. An output pays the recipient at least `amount`.

Why the day cannot be gamed: the day comes from the validity lower bound, which cannot be later than real time, so the agent cannot jump to a future day to reset the counter. Choosing an earlier day than `window_day` is rejected by rule 3.

## Invariants for `OwnerAction`
The owner signed. The owner can withdraw, or recreate the vault with new rules (new cap, allowlist, expiry, or agent key, which revokes the old agent at once). Works while paused and after expiry.

If `fees_due` is at least 1 ADA, there must also be exactly one vault input, and either an output to the collector of at least `fees_due`, or a single continuing vault output whose `fees_due` is not lower and whose value covers it. Below 1 ADA nothing is enforced, because such an output cannot be made.

## Invariants for `CollectFees`
The collector signed; exactly one vault input; `fees_due` is at least 1 ADA; one continuing output whose datum is unchanged except `fees_due = 0`, only the vault's asset, with `fees_due` less of it.

Why the fee is recorded instead of paid per spend: every Cardano output must hold about 1 ADA, far more than 1% of a small payment. The owner creates the datum, so a vault built by custom tooling could start with a negative balance; such a vault cannot be agent-spent.

## Allowlist Merkle tree
`leaf = blake2b_256(0x00 || CBOR(Address))`, `node = blake2b_256(0x01 || left || right)`. Distinct prefixes stop an inner node being presented as a leaf. Off-chain, leaves are sorted and de-duplicated, and an odd node is carried up unchanged. `leaf_matches_offchain` / `root_matches_offchain` (on-chain) and `merkle.test.ts` (off-chain) pin both implementations to the same values.

## What the vault does not protect against
- The owner's key being stolen (it has full control by design).
- A recipient on the allowlist misusing what it receives.
- The agent spending the full `daily_cap` to allowlisted recipients every day until the owner notices or the vault expires. Keep the cap small, the expiry short, and use `pause_protocol` or an owner update to stop it.
- ContractsLibrary (Settings) is pre-release and unaudited.

## Endpoint (`just serve`)
`GET /health`, `GET /vault`, `GET /allowlist` are public. `POST /pay {recipient, lovelace}` needs `Authorization: Bearer <API_KEY>`. Spends are serialised (each consumes the vault UTxO), and the call returns once the transaction is confirmed. The endpoint pre-checks the rules to give clear errors, but the validator decides.

## Limits and notes
- Spend transactions are valid for 3 minutes (`SPEND_TTL_MS`); a node converts times to slots only a short way ahead.
- Daily windows are UTC days.
- The agent wallet pays fees and collateral, so it needs a little ADA besides the vault's funds.
