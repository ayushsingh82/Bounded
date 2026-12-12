import { readFileSync } from "node:fs";

import { deserializeAddress, ForgeScript, mint, resolveScriptHash, TxBuilder } from "@meshsdk/core";

import { hasBundledBlueprint } from "./chain.js";
import {
  createWalletFromEnv,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  topupOnDevnet,
  waitForTx,
} from "./node.js";
import { allowlistRoot } from "./merkle.js";
import { ProtocolSettings } from "./settings.js";
import { DAY_MS, MIN_FEE_PAYOUT, remainingToday, unitOf, VaultContract } from "./vault.js";

// Owner commands for the agent vault. They sign with MNEMONIC (the OWNER's
// wallet), which is never given to the HTTP endpoint.
//
//   vault-owner-key                         print the owner's key hash
//   vault-agent-key                         print the agent's key hash (from AGENT_MNEMONIC)
//   vault-create <ada> <cap-ada/day> <days> <allowlist.json> <agent-key-hash>
//   token-mint <ticker> <amount>            mint a TEST token only your key can mint
//   token-vault-create <unit> <amount> <cap/day> <days> <allowlist.json> <agent-key-hash>
//   vault-status
//   vault-update [--cap <ada>] [--days <n>] [--allowlist <file>] [--agent <key-hash>]
//   vault-withdraw                          (add --token to update or withdraw the token vault)
//   vault-collect-fees <owner-key-hash>     signs with TREASURY_MNEMONIC, the fee collector
//
// `<allowlist.json>` is a JSON array of bech32 recipient addresses.

const ADA = 1_000_000n;
const adaToLovelace = (s: string): bigint => {
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`"${s}" is not an amount in ADA`);
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole!) * ADA + BigInt(frac.padEnd(6, "0"));
};
const fmt = (l: bigint): string => `${Number(l) / 1e6} ADA`;
const loadAllowlist = (file: string): string[] => JSON.parse(readFileSync(file, "utf-8")) as string[];

async function setup() {
  if (!hasBundledBlueprint()) throw new Error("No blueprint bundled. Run `just build` at the project root.");
  const loaded = loadEnv();
  if (!loaded.ok) throw new Error(`Missing configuration: ${loaded.missing.join(", ")} (see .env.example)`);
  const deployment = loadDeployment();
  if (!deployment) throw new Error("No settings.json. Run `just settings-init` first.");
  const { wallet, provider } = await createWalletFromEnv(loaded.env);
  const address = await wallet.getChangeAddress();
  // On a local devnet, fund the wallet from the faucet: one small UTxO for
  // collateral and two to spend. A no-op on a public network.
  if (await topupOnDevnet(provider, address, "10")) {
    await topupOnDevnet(provider, address, "1000");
    await topupOnDevnet(provider, address, "1000");
    await new Promise((r) => setTimeout(r, 4000)); // let the faucet UTxOs land
  }
  const network = await resolveNetwork(loaded.env, provider);
  const settings = new ProtocolSettings({ provider, wallet, network, deployment });
  const vault = new VaultContract({ provider, network, wallet, settings: settings.ref });
  const keyHash = deserializeAddress(address).pubKeyHash;
  return { provider, wallet, vault, settings, keyHash, network };
}

async function submit(
  provider: Parameters<typeof waitForTx>[0],
  built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string },
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash);
  return built.txHash;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "vault-owner-key": {
      const { keyHash } = await setup();
      return console.log(keyHash);
    }
    case "vault-agent-key": {
      const m = (process.env.AGENT_MNEMONIC ?? "").trim();
      if (!m) throw new Error("Set AGENT_MNEMONIC");
      process.env.MNEMONIC = m;
      const { keyHash } = await setup();
      return console.log(keyHash);
    }
    case "vault-create": {
      const [ada, cap, days, file, agent] = args;
      if (!ada || !cap || !days || !file || !agent) {
        throw new Error("usage: vault-create <ada> <cap-ada-per-day> <days-valid> <allowlist.json> <agent-key-hash>");
      }
      if (!/^[0-9a-f]{56}$/.test(agent)) throw new Error("agent key hash must be 56 hex characters");
      const { provider, vault } = await setup();
      const allowlist = loadAllowlist(file);
      const hash = await submit(
        provider,
        await vault.create(
          {
            agentKeyHash: agent,
            dailyCap: adaToLovelace(cap),
            allowlist,
            expiry: Date.now() + Number(days) * DAY_MS,
          },
          adaToLovelace(ada),
        ),
      );
      console.log(`vault created: ${hash}`);
      console.log(`vault address: ${vault.scripts().address}`);
      console.log(`allowlist root: ${allowlistRoot(allowlist)}`);
      return;
    }
    case "token-mint": {
      const [ticker, amount] = args;
      if (!ticker || !amount) throw new Error("usage: token-mint <ticker> <amount>");
      const { provider, wallet, network } = await setup();
      const address = await wallet.getChangeAddress();
      const script = ForgeScript.withOneSignature(address);
      const name = Buffer.from(ticker, "utf8").toString("hex");
      // Six decimals, like most stablecoins.
      const built = await new TxBuilder({ network, provider }).build(
        [mint.native({ script, assets: { [name]: adaToLovelace(amount) } })],
        { payer: wallet },
      );
      console.log(`minted: ${await submit(provider, built)}`);
      console.log(`unit: ${resolveScriptHash(script)}${name}`);
      return;
    }
    case "token-vault-create": {
      const [unit, amount, cap, days, file, agent] = args;
      if (!unit || !amount || !cap || !days || !file || !agent) {
        throw new Error("usage: token-vault-create <unit> <amount> <cap-per-day> <days> <allowlist.json> <agent-key-hash>");
      }
      if (!/^[0-9a-f]{56,120}$/.test(unit)) throw new Error("unit is the policy id followed by the hex asset name");
      if (!/^[0-9a-f]{56}$/.test(agent)) throw new Error("agent key hash must be 56 hex characters");
      const { provider, vault } = await setup();
      const hash = await submit(
        provider,
        await vault.create(
          { unit, agentKeyHash: agent, dailyCap: adaToLovelace(cap), allowlist: loadAllowlist(file), expiry: Date.now() + Number(days) * DAY_MS },
          adaToLovelace(amount),
        ),
      );
      console.log(`token vault created: ${hash}`);
      return;
    }
    case "vault-status": {
      const { vault, keyHash, settings } = await setup();
      const vaults = await vault.findVaults({ owner: keyHash });
      console.log(`vault address: ${vault.scripts().address}`);
      console.log(`paused: ${(await settings.read()).paused}`);
      if (vaults.length === 0) return console.log("no vault owned by this wallet");
      for (const v of vaults) {
        if (unitOf(v.datum)) {
          console.log(
            `- ${v.utxo.input.txHash}#${v.utxo.input.outputIndex}: token ${unitOf(v.datum)}, holds ${Number(v.amount) / 1e6}, ` +
              `cap ${Number(v.datum.dailyCap) / 1e6}/day, left today ${Number(remainingToday(v.datum, Date.now())) / 1e6}, fees owed ${Number(v.datum.feesDue) / 1e6}`,
          );
          continue;
        }
        console.log(
          `- ${v.utxo.input.txHash}#${v.utxo.input.outputIndex}: ${fmt(v.lovelace)}, ` +
            `cap ${fmt(v.datum.dailyCap)}/day, left today ${fmt(remainingToday(v.datum, Date.now()))}, ` +
            `fees owed ${fmt(v.datum.feesDue)}, agent ${v.datum.agent}, expires ${new Date(Number(v.datum.expiry)).toISOString()}`,
        );
      }
      return;
    }
    case "vault-update": {
      const { provider, vault, keyHash } = await setup();
      const [current, ...extra] = (await vault.findVaults({ owner: keyHash })).filter((v) => (unitOf(v.datum) !== "") === args.includes("--token"));
      if (!current || extra.length > 0) throw new Error("expected exactly one such vault (add --token for the token vault)");
      const cap = flag(args, "--cap");
      const days = flag(args, "--days");
      const file = flag(args, "--allowlist");
      const agent = flag(args, "--agent");
      if (agent && !/^[0-9a-f]{56}$/.test(agent)) throw new Error("agent key hash must be 56 hex characters");
      const hash = await submit(
        provider,
        await vault.ownerUpdate(current, {
          ...(cap && { dailyCap: adaToLovelace(cap) }),
          ...(days && { expiry: Date.now() + Number(days) * DAY_MS }),
          ...(file && { allowlist: loadAllowlist(file) }),
          ...(agent && { agentKeyHash: agent }),
        }),
      );
      return console.log(`vault updated: ${hash}`);
    }
    case "vault-withdraw": {
      const { provider, vault, keyHash } = await setup();
      const [current, ...extra] = (await vault.findVaults({ owner: keyHash })).filter((v) => (unitOf(v.datum) !== "") === args.includes("--token"));
      if (!current || extra.length > 0) throw new Error("expected exactly one such vault (add --token for the token vault)");
      return console.log(`withdrawn ${fmt(current.lovelace)}: ${await submit(provider, await vault.ownerWithdraw(current))}`);
    }
    case "vault-collect-fees": {
      const [owner] = args;
      if (!owner) throw new Error("usage: vault-collect-fees <owner-key-hash>");
      process.env.MNEMONIC = (process.env.TREASURY_MNEMONIC ?? "").trim();
      if (!process.env.MNEMONIC) throw new Error("Set TREASURY_MNEMONIC");
      const { provider, vault } = await setup();
      const due = (await vault.findVaults({ owner })).filter((v) => v.datum.feesDue >= MIN_FEE_PAYOUT);
      if (due.length === 0) return console.log("no vault owes a payable fee");
      for (const v of due) {
        const what = unitOf(v.datum) ? `${Number(v.datum.feesDue) / 1e6} token` : fmt(v.datum.feesDue);
        console.log(`collected ${what}: ${await submit(provider, await vault.collectFees(v))}`);
      }
      return;
    }
    default:
      throw new Error(
        "commands: vault-owner-key | vault-agent-key | vault-create | vault-status | vault-update | vault-withdraw | vault-collect-fees",
      );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
