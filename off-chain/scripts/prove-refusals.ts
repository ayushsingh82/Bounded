// Shows that the VALIDATOR, not the endpoint, refuses rule-breaking payments.
// It builds agent spends by hand, skipping every off-chain pre-check, and lets
// the chain's script evaluation judge them. Nothing is signed or submitted.
//
//   npx tsx scripts/prove-refusals.ts
//
// Needs off-chain/.env (preprod) and settings.json, like `just serve`.
import { readFileSync } from "node:fs";

import { deserializeAddress, guard, output, referenceInput, spend, TxBuilder, validity } from "@meshsdk/core";

import { findSettingsUtxo, LANGUAGE_VERSION } from "../src/chain.js";
import { allowlistProof } from "../src/merkle.js";
import { createWalletFromEnv, loadDeployment, loadEnv, resolveNetwork } from "../src/node.js";
import { chainTime, ProtocolSettings } from "../src/settings.js";
import { agentSpendRedeemer, encodeDatum, SPEND_TTL_MS, unitOf, utcDay, VaultContract } from "../src/vault.js";

const ADA = 1_000_000n;

const loaded = loadEnv();
process.env.MNEMONIC = process.env.AGENT_MNEMONIC;
const env = loadEnv();
if (!env.ok || !loaded) throw new Error("missing environment, see .env.example");
const deployment = loadDeployment();
if (!deployment) throw new Error("no settings.json");

const { wallet, provider } = await createWalletFromEnv(env.env);
const network = await resolveNetwork(env.env, provider);
const settings = new ProtocolSettings({ provider, wallet, network, deployment });
const contract = new VaultContract({ provider, network, wallet, settings: settings.ref });
const builder = new TxBuilder({ network, provider });

const allowlist = JSON.parse(readFileSync(process.env.ALLOWLIST_FILE ?? "allowlist.json", "utf-8")) as string[];
const agent = deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;
const vault = (await contract.findVaults({ owner: process.env.OWNER_KEY_HASH, agent })).find((v) => !unitOf(v.datum));
if (!vault) throw new Error("no vault found for this owner and agent");
const settingsUtxo = await findSettingsUtxo(provider, settings.ref);
if (!settingsUtxo) throw new Error("settings UTxO not found");
const stranger = deserializeAddress(process.env.STRANGER_ADDRESS ?? "").pubKeyHash ? process.env.STRANGER_ADDRESS! : "";

async function attempt(recipient: string, amount: bigint, proofFor: string, skipFee = false) {
  const t = await chainTime(provider);
  const day = utcDay(t);
  const before = day > vault!.datum.windowDay ? 0n : vault!.datum.spent;
  await builder.build(
    [
      spend.plutus({
        utxo: vault!.utxo,
        script: { code: contract.scripts().code, version: LANGUAGE_VERSION },
        redeemer: { data: agentSpendRedeemer(recipient, amount, allowlistProof(allowlist, proofFor)) },
        label: "vault",
      }),
      referenceInput({ utxo: settingsUtxo!, label: "settings" }),
      output({
        address: vault!.utxo.output.address,
        value: { lovelace: vault!.lovelace - amount },
        datum: { type: "inline", data: encodeDatum({
          ...vault!.datum,
          windowDay: day,
          spent: before + amount,
          feesDue: vault!.datum.feesDue + (skipFee ? 0n : (amount * contract.fee.bps) / 10_000n),
        }) },
        label: "vault-next",
      }),
      output({ address: recipient, value: { lovelace: amount }, label: "recipient" }),
      guard.pubKey({ keyHash: vault!.datum.agent }),
      validity({ from: t, until: t + SPEND_TTL_MS }),
    ],
    { payer: wallet },
  );
}

const overCap = vault.datum.dailyCap + ADA;
const cases = [
  { name: "control: 2 ADA to an allowlisted address", accept: true, run: () => attempt(allowlist[0]!, 2n * ADA, allowlist[0]!) },
  { name: `over the daily cap: ${overCap / ADA} ADA to an allowlisted address`, accept: false, run: () => attempt(allowlist[0]!, overCap, allowlist[0]!) },
  { name: "stranger: 2 ADA to an address not on the allowlist", accept: false, run: () => attempt(stranger, 2n * ADA, allowlist[0]!) },
  { name: "fee dodge: 2 ADA without recording the 1% fee", accept: false, run: () => attempt(allowlist[0]!, 2n * ADA, allowlist[0]!, true) },
];

let wrong = 0;
for (const c of cases) {
  let error = "";
  try {
    await c.run();
  } catch (e) {
    error = e instanceof Error ? e.message : JSON.stringify(e);
  }
  const accepted = error === "";
  if (accepted !== c.accept) wrong++;
  console.log(`${accepted === c.accept ? "PASS" : "FAIL"}  ${c.name}: ${accepted ? "accepted by the validator" : "rejected"}`);
  if (error) console.log(`      ${error.replace(/\s+/g, " ").slice(0, 400)}`);
}
process.exit(wrong ? 1 : 0);
