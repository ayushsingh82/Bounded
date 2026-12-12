<p align="center"><img src="docs/logo.svg" width="96" alt="Bounded logo"></p>

<h1 align="center">Bounded</h1>

<p align="center"><strong>Spending limits for AI agents, enforced on Cardano.</strong></p>

Give an AI agent a wallet and you give it all your money. Bounded gives it an *allowance* instead: an "agent vault", a smart-contract wallet where the owner sets a daily cap, a list of recipients the agent may pay, an expiry and a kill switch. The agent can spend inside those rules and nowhere else. A leaked key, a prompt injection or a buggy agent can lose at most one day's cap, only to addresses the owner approved.

Built for the Cardano DevX Hackathon with [`cardano-init`](https://github.com/input-output-hk/cardano-init) and IOG's [ContractsLibrary](https://github.com/input-output-hk/contracts-library).

**Contents:** [Quick start](#quick-start) · [How it works](#how-it-works) · [Web app](#web-app-nextjs) · [Endpoint](#endpoint) · [Fee](#protocol-fee) · [Stablecoins](#stablecoin-vaults) · [Merchants](#merchant-dashboard) · [Deployment](#deployment-preprod) · [Limits](#limits-and-honest-notes)

**Status:** deployed to Cardano preprod, and ADA and token payments, fee collection and the marketplace were run there ([transactions](#preprod-transactions)), and the preprod script rejects rule-breaking payments ([proof](#proof-that-the-chain-refuses)). Not audited.

## Quick start
Needs Node 22+, [`just`](https://just.systems), [Aiken](https://aiken-lang.org) and, for a local chain, Yaci DevKit (`npm i -g @bloxbean/yaci-devkit@0.12`).

```bash
just build                          # validators + off-chain library
just test-on-chain test-off-chain   # 63 Aiken tests + off-chain unit tests
just web                            # web app on http://localhost:3000
```
The web app shows live vault data only when the [endpoint](#local-end-to-end-run) is running.

### Run against preprod
```bash
just frontend   # agent endpoint + web app on http://localhost:3000, on preprod
```
Needs `off-chain/.env` (see [`off-chain/.env.example`](off-chain/.env.example): your Blockfrost preprod project id and two throwaway wallets) and a deployment (`just settings-init`, then `just vault-create`, in `off-chain/`). To try your own vault with only a browser wallet, open **My vault** in the app.

## Team
| Name | Role |
|---|---|
| [@ayushsingh82](https://github.com/ayushsingh82) | Solo: contracts, off-chain code and web app |

## What is new and what is not
Bounded is a new project, made for this hackathon by one person. Work began on 9 December 2026, before the official start on 10 December at 12:00 UTC, so not all of it was written after that.

| Part | When |
|---|---|
| `cardano-init` scaffold, first version of the vault validator and Merkle library, off-chain transactions, endpoint, owner command line, spec and first frontend | **Before the start** (9 and 10 December) |
| 1% protocol fee, token vaults, API marketplace, **My vault** wallet page, merchant dashboard, preprod deployment and the refusal proof | During the hackathon |

The commit dates in this repository (11 and 12 December) show when code was committed, not when it was first written.

**Open-source components:** [`cardano-init`](https://github.com/input-output-hk/cardano-init) (project template), [ContractsLibrary](https://github.com/input-output-hk/contracts-library) (Settings protocol), the Aiken standard library, [MeshJS](https://meshjs.dev), [`@noble/hashes`](https://github.com/paulmillr/noble-hashes), [Next.js](https://nextjs.org) and [Yaci DevKit](https://devkit.yaci.xyz).

## How it works

```mermaid
flowchart TB
    owner(["👤 Vault owner<br/>Eternl or Lace wallet"])
    user(["🧑‍💻 App user"])
    agent(["🤖 AI agent or any client"])

    subgraph app["Web app · Next.js"]
        myvault["My vault page<br/>create · change · withdraw"]
        chat["Agent chat<br/>Recipients"]
        market["API marketplace<br/>pay per call"]
    end

    subgraph server["Agent endpoint · holds only the agent key"]
        pay["POST /pay<br/>API key · pre-checks · one spend at a time"]
    end

    subgraph chain["Cardano preprod"]
        vault{{"🔒 Vault<br/>vault.ak"}}
        settings[("Settings<br/>pause switch")]
        payee["✅ Approved recipient"]
        stranger["⛔ Anyone else"]
    end

    collector["💰 Fee collector"]
    vault -- "1% fee, once it reaches 1 ADA" --> collector
    owner -- "signs in the browser" --> myvault
    myvault -- "owner transactions" --> vault
    user --> chat
    user --> market
    chat -- "access code" --> pay
    market -- "access code" --> pay
    agent -- "API key" --> pay
    pay -- "AgentSpend, signed by the agent" --> vault
    settings -. "read on every agent spend" .-> vault
    vault -- "within cap, on the list, not expired" --> payee
    vault -. "rejected" .-x stranger

    classDef person fill:#fff3c4,stroke:#b7791f,stroke-width:2px,color:#3d2c00
    classDef web fill:#dbeafe,stroke:#2563eb,stroke-width:2px,color:#0b2a66
    classDef svc fill:#ede9fe,stroke:#7c3aed,stroke-width:2px,color:#2e1065
    classDef lock fill:#067a46,stroke:#034d2c,stroke-width:3px,color:#ffffff
    classDef good fill:#d1fae5,stroke:#059669,stroke-width:2px,color:#064e3b
    classDef bad fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#7f1d1d

    class owner,user,agent person
    class myvault,chat,market web
    class pay svc
    class vault lock
    class collector good
    class settings,payee good
    class stranger bad

    style app fill:#eff6ff,stroke:#2563eb,color:#0b2a66
    style server fill:#f5f3ff,stroke:#7c3aed,color:#2e1065
    style chain fill:#ecfdf5,stroke:#067a46,color:#064e3b
```

The web app never holds the owner's key: the wallet signs in the browser, and the app only relays chain reads and the signed transaction to Blockfrost.

### A vault from start to finish

```mermaid
sequenceDiagram
    autonumber
    actor Owner as 👤 Owner
    participant Wallet as 👛 Wallet
    actor Agent as 🤖 Agent
    participant API as ⚙️ Endpoint
    participant Chain as 🔒 Vault on Cardano

    rect rgba(245, 180, 40, 0.16)
        Note over Owner,Chain: Set up
        Owner->>Wallet: Choose cap, recipients, expiry and amount
        Wallet->>Chain: Signed "create vault" transaction
    end

    rect rgba(16, 185, 129, 0.16)
        Note over Agent,Chain: Allowed payment
        Agent->>API: POST /pay (recipient, amount)
        API->>Chain: AgentSpend signed with the agent key, 1% fee recorded
        Chain-->>API: Accepted, rest stays in the vault
        API-->>Agent: Transaction hash and what is left today
    end

    rect rgba(239, 68, 68, 0.16)
        Note over Agent,Chain: Rule-breaking payment
        Agent->>API: Pay a stranger, or go over the cap
        API-->>Agent: Refused with the reason
        Note over API,Chain: If the endpoint were bypassed, the validator rejects it too
    end

    rect rgba(59, 130, 246, 0.16)
        Note over Owner,Chain: Owner stays in control
        Owner->>Wallet: Change rules, revoke the agent or withdraw
        Wallet->>Chain: Signed owner transaction
    end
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
| Protocol fee | Each agent payment adds 1% of its amount to the fees the vault owes. From 1 ADA up, the collector can take it, and the owner cannot empty the vault or erase it without paying. |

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
- Validators are small and auditable. The whole policy is one Aiken file with 57 tests.
- Native multi-asset support lets the same vault hold a stablecoin instead of ADA.

## Tools used
| Requirement | How |
|---|---|
| `cardano-init` | Project scaffolded with it (`--contracts-library`, Aiken + MeshJS + Yaci DevKit). |
| ContractsLibrary | The vault reads the library's **Settings** protocol as its kill switch (`pause_protocol`). |
| Aiken | `on-chain/`: vault validator and Merkle library. |
| MeshJS | `off-chain/`: transaction building, endpoint, owner CLI. |
| Yaci DevKit | `devnet/`: local end-to-end tests. |

## Protocol fee
Bounded takes **1% of each agent payment**. Creating, changing and withdrawing a vault have no Bounded fee; the usual Cardano network fee applies to every transaction.

| Step | What happens |
|---|---|
| Agent pays 100 ADA | The recipient gets the full 100 ADA. The vault records 1 ADA as `fees_due`. |
| Total reaches 1 ADA | The fee collector can take exactly that amount (`just vault-collect-fees`, in `off-chain/`). |
| Owner withdraws while 1 ADA or more is owed | The same transaction must pay the collector. |
| Total is under 1 ADA | Nothing is collected: Cardano cannot send an output that small. |

The rate and the collector are parameters of the vault script, so neither the agent nor the server can change or skip them. The collector on preprod is [`addr_test1qz9q…p9lqz`](https://preprod.cardanoscan.io/address/addr_test1qz9qd6lw9er0vqxcftacxdyr97lg3r90t4ujlhuxzpnurv260pdl9tryjup6xhq6tdxzpjr93aw29kyeyn72pdgj7wlshp9lqz). A fee has been recorded and collected on preprod ([transactions](#preprod-transactions)).

## Stablecoin vaults
A vault holds either ADA or one native token. The cap, the spend counter, the allowlist and the 1% fee work the same way, counted in that token.

- The preprod demo uses **tUSD, a test token we mint ourselves**. It is not a real stablecoin and has no value.
- Any native token works by its unit (policy id + asset name), so a real one such as USDCx can be used once you hold it on the network you deploy to. We have not tested a real stablecoin.
- Every Cardano output carries some ADA, so for a token payment the **agent wallet adds about 1.2 ADA** to the recipient's output. The vault's ADA is never touched.
- The token's decimals are assumed to be 6, including the 1-token fee payout threshold.

```bash
just token-mint tUSD 1000                                  # in off-chain/; prints the unit
just token-vault-create <unit> 500 200 30 allowlist.json <agent-key-hash>
```
The endpoint pays from the token vault with `"asset": "token"` in `POST /pay`. In the app, **My vault** can mint test tUSD to your own wallet and create a tUSD vault.

## Merchant dashboard
`/dashboard/merchant` shows an API provider what agents have paid them, read from preprod: total, number of calls and the latest five sales. **Pro** (5 tADA for 30 days, paid to the fee collector from the provider's wallet) adds the full history, revenue by day and CSV export. The payment is checked on chain. The underlying data is public, so Pro pays for the analysis, not for secrecy. It reads up to the 40 latest transactions of an address.

## Deployment (preprod)

| Item | Value |
|---|---|
| Network | preprod |
| Vault script address | [`addr_test1wr53r550qphya5z3zs69e3dtuj3galur3stscfvn8yeqyqg22ewkh`](https://preprod.cardanoscan.io/address/addr_test1wr53r550qphya5z3zs69e3dtuj3galur3stscfvn8yeqyqg22ewkh) |
| Vault script hash | `e911d28f006e4ed05114345cc5abe4a28eff838c170c259339320201` |
| Settings policy ID | `a8158a57a304d23edbe8659f2c3563f90699966a6bf806aa112c420f` |
| Settings address | `addr_test1wz5ptzjh5vzdy0kmapje7tp4v0usdxvkdf4lsp42zykyyrcnpxw6p` |
| Protocol fee | 1% of each agent payment |
| Fee collector | `addr_test1qz9qd6lw9er0vqxcftacxdyr97lg3r90t4ujlhuxzpnurv260pdl9tryjup6xhq6tdxzpjr93aw29kyeyn72pdgj7wlshp9lqz` |
| Test token (tUSD) unit | `f01350ce20e985df4c68e5858987f8960e55ea3b5367ad552b6442e674555344` |
| Public endpoint | Not hosted; run it locally with `just serve` in `off-chain/` |

### Preprod transactions

All on 12 December 2026 (UTC).

| Time | What happened | Details | Transaction |
|---|---|---|---|
| 07:57 | Fund the owner wallet from the faucet | 10,000 tADA | [`a5e17e1b…c14c54c6`](https://preprod.cardanoscan.io/transaction/a5e17e1b9cd027d9b0a88fd0655c3b74798338f8551d515f07d1ae2cc14c54c6) |
| 07:58 | Launch the pause settings (ContractsLibrary) | not paused | [`1da52561…9d95a408`](https://preprod.cardanoscan.io/transaction/1da52561a0626db5943290ce6ca2c97d68529fbeb8109c3dd30a12229d95a408) |
| 07:58 | Fund the agent wallet for fees and collateral | 100 tADA | [`8c4fca62…bee291cc`](https://preprod.cardanoscan.io/transaction/8c4fca62936f8cca12a82eb07ecddfa82097c41087a038104a6f1ae1bee291cc) |
| 11:39 | Create the ADA vault | 100 tADA, cap 10 per day, 30 days | [`67fcd9f8…bec37f96`](https://preprod.cardanoscan.io/transaction/67fcd9f8220e0ae764f1cc4a62cd6f07e76db383666ab14818b57fc8bec37f96) |
| 11:41 | Mint the tUSD test token | 1,000 tUSD | [`3e78c365…7cbf197a`](https://preprod.cardanoscan.io/transaction/3e78c365047d51e7b4afab66496b01988ad403be6c87051467dca6847cbf197a) |
| 11:42 | Create the tUSD vault | 500 tUSD, cap 200 per day | [`8d70ff3f…3991275f`](https://preprod.cardanoscan.io/transaction/8d70ff3fac9f4ba236574a7d64b08480abe81cc9184902aa01ef48593991275f) |
| 11:45 | Agent pays an approved provider in ADA | 2 tADA | [`cd0e493a…68f7c28d`](https://preprod.cardanoscan.io/transaction/cd0e493a7b39c89785465b7135055c37b98dbaee142f1539cc9e6fb668f7c28d) |
| 11:46 | Agent pays the same provider in tUSD | 100 tUSD, 1 tUSD fee recorded | [`fe9382eb…522adba6`](https://preprod.cardanoscan.io/transaction/fe9382ebdc0ea3c25f35e6d60abc87a89e5e8eaf7c0b23d5967ebec1522adba6) |
| 11:48 | Buy one call in the API marketplace | 1 tADA | [`bfe62b95…3414eec1`](https://preprod.cardanoscan.io/transaction/bfe62b958f087da498f92f89f12ff1df57ec22355c318d919b4a6ecb3414eec1) |
| 11:49 | Fee collector takes the fee | 1 tUSD paid out | [`ee07fc56…8d97aa83`](https://preprod.cardanoscan.io/transaction/ee07fc56e177cd294ed27a0b7e7405af26a30c49495ccd6fd72b06808d97aa83) |
| 11:50 | Provider buys Merchant Pro | 5 tADA, 30 days | [`1bb846fb…e75ee163`](https://preprod.cardanoscan.io/transaction/1bb846fbb0744f1de94dc16bdb7a6e7f7f491ff8bd3b00123c57908ee75ee163) |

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

> The vault devnet integration test passed against a persistent devnet before the protocol fee was added and has not been re-run since. Start one with `just -f devnet/Justfile dev`; in the throwaway devnet used by `just test-integration` it can stall while waiting for a transaction.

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
just vault-withdraw                           # take everything out (pays fees owed)
just vault-collect-fees <owner-key-hash>      # fee collector only (TREASURY_MNEMONIC)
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
| `/dashboard/market` | API marketplace: live preprod data, bought one call at a time from the vault |
| `/dashboard/merchant` | Sales to an API provider, with a paid Pro tier |
| `/dashboard/vault` | Connect Eternl, Lace or another CIP-30 wallet: create a vault, change its rules, withdraw |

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

### API marketplace
Each listing is a real route of this app, `/api/market/<id>`. A `GET` answers `402 Payment Required` with the price and the provider's address. A `POST` pays from the agent's vault and, once the payment confirms, returns the data. Providers must be on the vault's allowlist: the one that is not gets refused. The providers are demo listings run by this app; there are no third-party sellers yet.

### Deploying the web app (Vercel)
Root directory `frontend`. Environment variables:

| Name | Purpose |
|---|---|
| `BLOCKFROST_PROJECT_ID` | marketplace data and the wallet page (preprod) |
| `VAULT_API_URL`, `VAULT_API_KEY` | the hosted agent endpoint |
| `ACCESS_CODE` | **set this on a public site**, or anyone can spend from your vault |

Without the endpoint, the landing page works and the dashboard shows "Offline". After changing transaction code in `off-chain/src`, run `npm run sync-onchain` in `frontend/`.

## Proof that the chain refuses
`npx tsx scripts/prove-refusals.ts` (in `off-chain/`) builds agent payments by hand, skipping every off-chain check, and lets the preprod script evaluation judge them. Nothing is submitted. Run on 12 December 2026:

```
PASS  control: 2 ADA to an allowlisted address: accepted by the validator
PASS  over the daily cap: 11 ADA to an allowlisted address: rejected
PASS  stranger: 2 ADA to an address not on the allowlist: rejected
PASS  fee dodge: 2 ADA without recording the 1% fee: rejected
```

## Business model (draft)
- **Per-payment fee (built):** the contract records 1% of every agent payment as owed by the vault. It is paid out once it reaches 1 ADA, because Cardano outputs cannot hold much less than that. Amounts still under 1 ADA when a vault is closed are not collected.
- **Subscription for teams:** managed vaults, per-agent policies, spend dashboards and alerts for teams that run several agents.
- **Why it can work:** every autonomous agent that handles money needs spending limits before a company will let it near funds. The contract is open; the value is the hosted service, monitoring and integrations (agent frameworks, payment protocols).
- No revenue figures are claimed here: this is a hackathon prototype and none have been measured.

## Limits and honest notes
- ContractsLibrary is pre-release and **not audited**. The vault validator has not been audited either.
- The agent can spend the full daily cap to allowlisted recipients every day until the owner notices or the vault expires. Keep caps small and expiries short.
- A vault holds ADA or one native token. Daily windows are UTC days. Spend transactions are valid for 3 minutes.
- Requests to `/pay` wait for on-chain confirmation, so they take about as long as a block or two.

## Repo layout
```
on-chain/     Aiken: validators/vault.ak, lib/merkle.ak
off-chain/    MeshJS: vault.ts, merkle.ts, server.ts, vault-cli.ts (+ tests)
frontend/     Next.js landing page, dashboard, agent chat, marketplace and wallet page
devnet/       Yaci DevKit local chain and smoke test
spec/         vault.md: actors, state, invariants
blueprint/    CIP-57 blueprint (generated by `just build`)
```
`AGENTS.md` describes the cardano-init component contract (blueprint and `.env` seams). The template's gift-card example has been removed; only the vault is left.
