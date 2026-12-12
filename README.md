# Bounded

**Spending limits for AI agents, enforced on Cardano.**

Give an AI agent a wallet and you give it all your money. Bounded gives it an *allowance* instead: an "agent vault", a smart-contract wallet where the owner sets a daily cap, a list of recipients the agent may pay, an expiry and a kill switch. The agent can spend inside those rules and nowhere else. A leaked key, a prompt injection or a buggy agent can lose at most one day's cap, only to addresses the owner approved.

Built for the Cardano DevX Hackathon with [`cardano-init`](https://github.com/input-output-hk/cardano-init) and IOG's [ContractsLibrary](https://github.com/input-output-hk/contracts-library).

**Contents:** [Quick start](#quick-start) · [How it works](#how-it-works) · [Web app](#web-app-nextjs) · [Endpoint](#endpoint) · [Deployment](#deployment-preprod) · [Limits](#limits-and-honest-notes)

**Status:** deployed to Cardano preprod, and tested end to end on a local Yaci devnet. On preprod an allowed payment went through ([transactions](#preprod-transactions)), and the endpoint refused a payment to an address off the allowlist before submitting it. Not audited.

## Quick start
Needs Node 22+, [`just`](https://just.systems), [Aiken](https://aiken-lang.org) and, for a local chain, Yaci DevKit (`npm i -g @bloxbean/yaci-devkit@0.12`).

```bash
just build                          # validators + off-chain library
just test-on-chain test-off-chain   # 39 Aiken tests + off-chain unit tests
just web                            # web app on http://localhost:3000
```
The web app shows live vault data only when the [endpoint](#local-end-to-end-run) is running.

## Team
| Name | Role |
|---|---|
| _add team members_ | |

## How it works

```
 Owner (own key, never on a server)              AI agent / any client
        │  create · update · withdraw                    │  POST /pay  (API key)
        ▼                                                ▼
   owner CLI ──────────────┐                 ┌───────────────────────┐
                           │                 │ Endpoint (agent key)  │
                           │                 │ pre-checks, queues    │
                           │                 └──────────┬────────────┘
                           ▼                            ▼
              ┌──────────────────────────────────────────────────────┐
              │                  Cardano (preprod)                   │
              │  Vault UTxO ◄── reference ── Settings UTxO           │
              │  (vault.ak)        pause?     (ContractsLibrary)     │
              │      │ AgentSpend                                    │
              │      ▼                                               │
              │  allowlisted recipient                               │
              └──────────────────────────────────────────────────────┘
```

### The rules (enforced by the validator, `on-chain/validators/vault.ak`)
| Rule | What stops a bad spend |
|---|---|
| Agent-only | The agent's key must sign. |
| Daily cap | The UTC-day total cannot exceed `daily_cap`. The counter lives in the datum and resets each day. |
| Allowlist | The recipient must prove membership in a Merkle tree whose root is in the datum. Scales to many recipients. |
| Expiry | The transaction must end before `expiry`. |
| Kill switch | While the ContractsLibrary Settings flag `pause_protocol` is on, all agent spends fail. |
| No double spend of one payment | Exactly one vault input and one continuing output per spend. |
| Owner override | The owner can withdraw or change the rules at any time, even when paused or expired. A new agent key revokes the old one at once. |

Full detail and invariants: [`spec/vault.md`](spec/vault.md).

### What an attacker gets
| Attack | Result |
|---|---|
| Agent key stolen | Can spend up to the daily cap, only to allowlisted addresses, until the owner revokes. |
| API key stolen | Same as above: the endpoint only passes requests on; the chain decides. |
| Agent tricked into paying a stranger | Rejected on chain: not on the allowlist. |
| Agent loops and spams payments | Rejected on chain once the daily cap is used up. |
| Owner key stolen | Full control, by design. Keep it off any server. |

## Why Cardano
- The eUTxO model makes each spend an isolated, deterministic transaction: its validity is known before it is sent.
- Validators are small and auditable. The whole policy is one Aiken file with 39 tests.
- Native multi-asset support leaves room to extend the vault to stablecoins.

## Tools used
| Requirement | How |
|---|---|
| `cardano-init` | Project scaffolded with it (`--contracts-library`, Aiken + MeshJS + Yaci DevKit). |
| ContractsLibrary | The vault reads the library's **Settings** protocol as its kill switch (`pause_protocol`). |
| Aiken | `on-chain/`: vault validator and Merkle library. |
| MeshJS | `off-chain/`: transaction building, endpoint, owner CLI. |
| Yaci DevKit | `devnet/`: local end-to-end tests. |

## Deployment (preprod)

| Item | Value |
|---|---|
| Network | preprod |
| Vault script address | [`addr_test1wpmpz5ef7unp7n8y2atpe5vc2hs0l5njqg6fm5hrj9j9z3s643a99`](https://preprod.cardanoscan.io/address/addr_test1wpmpz5ef7unp7n8y2atpe5vc2hs0l5njqg6fm5hrj9j9z3s643a99) |
| Vault script hash | `76115329f7261f4ce457561cd19855e0ffd27202349dd2e391645146` |
| Settings policy ID | `a8158a57a304d23edbe8659f2c3563f90699966a6bf806aa112c420f` |
| Settings address | `addr_test1wz5ptzjh5vzdy0kmapje7tp4v0usdxvkdf4lsp42zykyyrcnpxw6p` |
| Public endpoint | Not hosted; run it locally with `just serve` in `off-chain/` |

### Preprod transactions

All on 12 December 2026 (UTC).

| Time | What happened | Details | Transaction |
|---|---|---|---|
| 07:57 | Fund the owner wallet from the faucet | 10,000 tADA | [`a5e17e1b…c14c54c6`](https://preprod.cardanoscan.io/transaction/a5e17e1b9cd027d9b0a88fd0655c3b74798338f8551d515f07d1ae2cc14c54c6) |
| 07:58 | Launch the pause settings (ContractsLibrary) | not paused | [`1da52561…9d95a408`](https://preprod.cardanoscan.io/transaction/1da52561a0626db5943290ce6ca2c97d68529fbeb8109c3dd30a12229d95a408) |
| 07:58 | Fund the agent wallet for fees and collateral | 100 tADA | [`8c4fca62…bee291cc`](https://preprod.cardanoscan.io/transaction/8c4fca62936f8cca12a82eb07ecddfa82097c41087a038104a6f1ae1bee291cc) |
| 08:01 | Create the vault | 100 tADA, cap 10 per day, 30 days | [`68660fa7…9c5bcc4f`](https://preprod.cardanoscan.io/transaction/68660fa7558ef95043dddf69ec25134575705a2814048757fc3df6609c5bcc4f) |
| 08:03 | Agent pays an allowlisted address through the vault | 2 tADA, 8 left that day | [`e2f37cbb…3fc2d256`](https://preprod.cardanoscan.io/transaction/e2f37cbb957f965a0260660cb87d01fda26d4c9856971f194f8784143fc2d256) |

Note: Blockfrost ends preprod API access on 30 December 2026.

## Using it

```bash
just build && just test-on-chain test-off-chain   # build and unit tests
just test-integration                            # devnet tests (see note below)
```

### Local end-to-end run
Needs Yaci DevKit: `npm i -g @bloxbean/yaci-devkit@0.12`.

```bash
just -f devnet/Justfile dev                   # persistent devnet, writes .env
cd off-chain
cp allowlist.example.json allowlist.json      # edit: recipient addresses
just settings-init                            # launch the kill switch (owner key = MNEMONIC)
just vault-agent-key                          # prints the agent key hash (needs AGENT_MNEMONIC)
just vault-create 50 10 7 allowlist.json <agent-key-hash>   # 50 ADA, 10 ADA/day, 7 days
just serve                                    # the public endpoint
```

> The vault devnet integration test passes against a persistent devnet (`just -f devnet/Justfile dev`). In the throwaway devnet used by `just test-integration` it can stall while waiting for a transaction.

### Endpoint
| Route | Auth | Purpose |
|---|---|---|
| `GET /health` | none | Liveness, network, vault address, agent key hash |
| `GET /vault` | none | Balance, daily cap, spent and remaining today, paused, expiry |
| `GET /allowlist` | none | Recipients the agent may pay |
| `POST /pay` | `Authorization: Bearer <API_KEY>` | Body `{"recipient": "addr…", "lovelace": "4000000"}`. Returns the confirmed transaction hash. |

```bash
curl localhost:8787/vault
curl -X POST localhost:8787/pay -H "Authorization: Bearer $API_KEY" \
     -d '{"recipient":"addr_test1...","lovelace":"4000000"}'
```
Refusals return a clear reason (`422`): not on the allowlist, over the daily cap, expired. Missing key returns `401`. Spends are queued one at a time, since each consumes the vault UTxO.

### Owner commands
Run these from `off-chain/`.
```bash
just vault-status
just vault-update --cap 5                     # change the daily cap (resets today's counter)
just vault-update --agent <new-key-hash>      # revoke the agent immediately
just vault-withdraw                           # take everything out
just pause                                    # global kill switch on (just unpause to resume)
```

### Preprod
Set `CARDANO_NETWORK=preprod` (already the default in `.env`) and either `BLOCKFROST_PROJECT_ID` or `DEMETER_API_KEY`. Fund separate owner and agent wallets from the preprod faucet. The agent wallet also needs a little ADA for fees and collateral. See [`off-chain/.env.example`](off-chain/.env.example).

## Web app (Next.js)
| Page | What it shows |
|---|---|
| `/` | Landing page: how it works, the rules, what happens under attack |
| `/dashboard` | Live vault limits, today's allowance, recent payments |
| `/dashboard/agent` | Chat where the agent calls the vault tools |
| `/dashboard/recipients` | The allowlist, with direct payments |
| `/dashboard/payments` | Payments made from this browser |

### One-command local demo
```bash
just demo      # devnet + fresh vault (100 ADA, 10 ADA/day) + endpoint + http://localhost:3000
```
It uses throwaway keys kept in `.demo/`. Ctrl-C stops it. Needs Yaci DevKit.

### Run the web app against your own endpoint
```bash
cp frontend/.env.example frontend/.env.local   # set VAULT_API_KEY, optionally ANTHROPIC_API_KEY
just -f off-chain/Justfile serve               # terminal 1
just web                                       # terminal 2
```
With `ANTHROPIC_API_KEY` the chat is a Claude agent with `get_vault`, `list_allowlist` and `pay` tools. Without it, a built-in demo agent understands `status`, `allowlist` and `pay 2 ada to 1`. Keys stay on the server and are never sent to the browser.

## Business model (draft)
- **Per-payment fee:** a small fee on each settled agent payment, taken by the hosted endpoint, which is the part teams would pay to avoid running themselves.
- **Subscription for teams:** managed vaults, per-agent policies, spend dashboards and alerts for teams that run several agents.
- **Why it can work:** every autonomous agent that handles money needs spending limits before a company will let it near funds. The contract is open; the value is the hosted service, monitoring and integrations (agent frameworks, payment protocols).
- No revenue figures are claimed here: this is a hackathon prototype and none have been measured.

## Limits and honest notes
- ContractsLibrary is pre-release and **not audited**. The vault validator has not been audited either.
- The agent can spend the full daily cap to allowlisted recipients every day until the owner notices or the vault expires. Keep caps small and expiries short.
- Vaults hold ADA only. Daily windows are UTC days. Spend transactions are valid for 3 minutes.
- Requests to `/pay` wait for on-chain confirmation, so they take about as long as a block or two.

## Repo layout
```
on-chain/     Aiken: validators/vault.ak, lib/merkle.ak
off-chain/    MeshJS: vault.ts, merkle.ts, server.ts, vault-cli.ts (+ tests)
frontend/     Next.js landing page, dashboard and agent chat
devnet/       Yaci DevKit local chain and smoke test
spec/         vault.md: actors, state, invariants
blueprint/    CIP-57 blueprint (generated by `just build`)
```
`AGENTS.md` describes the cardano-init component contract (blueprint and `.env` seams). The template's gift-card example has been removed; only the vault is left.
