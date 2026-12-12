# Agent spending vault

A script-locked ADA wallet. A human **owner** sets the rules; an AI **agent** can pay out only within them. The chain enforces the rules, so the agent's key (and the HTTP endpoint that uses it) can never move more than the rules allow.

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

The validator is parameterised by the Settings NFT (`settings_policy`, `settings_token_name`). All vaults for one deployment share a script address, so a vault is identified by its datum (clients filter by `owner` and `agent`).

## Redeemers
- `AgentSpend { recipient, amount, proof }`
- `OwnerAction`

## Invariants for `AgentSpend` (all must hold)
1. The agent signed.
2. Settings `pause_protocol` is false (Settings UTxO read as a reference input).
3. Validity range is finite, its upper bound is at or before `expiry`, and the day of its lower bound is not before `window_day`.
4. The recipient is in the Merkle tree (`proof`) and is not the vault itself.
5. `amount > 0`; the day's total after this spend is at most `daily_cap`. On a later day than `window_day` the counter restarts from 0.
6. Exactly one input at the vault address in the transaction (no double satisfaction).
7. Exactly one output at the vault address, carrying a datum equal to the old one except `window_day = day` and `spent = new total`; ADA only; its lovelace is the input's minus `amount`.
8. An output pays the recipient at least `amount`.

Why the day cannot be gamed: the day comes from the validity lower bound, which cannot be later than real time, so the agent cannot jump to a future day to reset the counter. Choosing an earlier day than `window_day` is rejected by rule 3.

## Invariants for `OwnerAction`
The owner signed. Nothing else: the owner can withdraw, or recreate the vault with new rules (new cap, allowlist, expiry, or agent key, which revokes the old agent at once). Works while paused and after expiry.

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
