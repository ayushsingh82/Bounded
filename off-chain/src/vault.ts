import {
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  type Data,
  type NetworkInput,
  type UTxO,
  mConStr0,
  mConStr1,
  referenceInput,
  spend,
  output,
  guard,
  validity,
  TxBuilder,
  type BuiltTx,
  type TxWallet,
} from "@meshsdk/core";

import {
  findSettingsUtxo,
  findValidator,
  bundledBlueprint,
  type VaultProvider,
  type SettingsRef,
  LANGUAGE_VERSION,
} from "./chain.js";
import { addressData, allowlistProof, allowlistRoot, type ProofStep } from "./merkle.js";
import { chainTime } from "./settings.js";

// Off-chain bindings for the agent spending vault (on-chain/validators/vault.ak).
// Framework-agnostic and free of Node-only imports, like ./chain.ts.

export const DAY_MS = 86_400_000;

/**
 * How long an agent spend transaction stays valid (ms). Kept short: a node can
 * only convert times to slots a limited way ahead of its tip (a few minutes on
 * a devnet with 10-minute epochs).
 */
export const SPEND_TTL_MS = 180_000;

/** The vault's on-chain state (its inline datum). */
export type VaultDatum = {
  owner: string; // payment key hash, hex
  agent: string; // payment key hash, hex
  dailyCap: bigint; // lovelace per UTC day
  windowDay: bigint; // UTC day index `spent` refers to
  spent: bigint; // lovelace spent during `windowDay`
  allowlistRoot: string; // hex
  expiry: bigint; // POSIX ms
};

export type VaultUtxo = { utxo: UTxO; datum: VaultDatum; lovelace: bigint };

/** What the owner chooses when creating or updating a vault. */
export type VaultRules = {
  agentKeyHash: string;
  dailyCap: bigint;
  /** Bech32 addresses the agent may pay. */
  allowlist: string[];
  /** POSIX ms after which the agent can no longer spend. */
  expiry: number;
};

export const utcDay = (ms: number): bigint => BigInt(Math.floor(ms / DAY_MS));

// ------------------------------- encoding ------------------------------------

export function encodeDatum(d: VaultDatum): Data {
  return mConStr0([d.owner, d.agent, d.dailyCap, d.windowDay, d.spent, d.allowlistRoot, d.expiry]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

export function decodeDatum(cbor: string): VaultDatum {
  const json = deserializeDatum<PlutusJson>(cbor);
  const f = json.fields ?? [];
  const bytes = (i: number): string => {
    const b = f[i]?.bytes;
    if (typeof b !== "string") throw new Error(`Vault datum field ${i} is not bytes`);
    return b;
  };
  const int = (i: number): bigint => {
    const v = f[i]?.int;
    if (v === undefined) throw new Error(`Vault datum field ${i} is not an integer`);
    return BigInt(v);
  };
  if (f.length !== 7) throw new Error("Not a vault datum (expected 7 fields)");
  return {
    owner: bytes(0),
    agent: bytes(1),
    dailyCap: int(2),
    windowDay: int(3),
    spent: int(4),
    allowlistRoot: bytes(5),
    expiry: int(6),
  };
}

const proofData = (proof: ProofStep[]): Data =>
  proof.map((s) => mConStr0([s.sibling, s.siblingOnLeft ? mConStr1([]) : mConStr0([])]));

/** Redeemer `AgentSpend { recipient, amount, proof }`. */
export const agentSpendRedeemer = (recipient: string, amount: bigint, proof: ProofStep[]): Data =>
  mConStr0([addressData(recipient), amount, proofData(proof)]);

/** Redeemer `OwnerAction`. */
export const ownerRedeemer = (): Data => mConStr1([]);

// ------------------------------- pure rules ----------------------------------

export type SpendPlan =
  | { ok: true; next: VaultDatum; day: bigint }
  | { ok: false; reason: string };

/**
 * The same checks the validator makes, evaluated off-chain, to give a clear
 * error before a transaction is built. The chain remains the only authority.
 */
export function planSpend(
  datum: VaultDatum,
  vaultLovelace: bigint,
  recipientInAllowlist: boolean,
  amount: bigint,
  now: number,
): SpendPlan {
  if (amount <= 0n) return { ok: false, reason: "amount must be positive" };
  if (!recipientInAllowlist) return { ok: false, reason: "recipient is not on the allowlist" };
  const until = now + SPEND_TTL_MS;
  if (BigInt(until) > datum.expiry) return { ok: false, reason: "the vault has expired" };
  const day = utcDay(now);
  if (day < datum.windowDay) return { ok: false, reason: "clock is behind the vault's window" };
  const before = day > datum.windowDay ? 0n : datum.spent;
  if (before + amount > datum.dailyCap) {
    return {
      ok: false,
      reason: `over the daily cap: ${datum.dailyCap - before} lovelace left today`,
    };
  }
  if (amount > vaultLovelace) return { ok: false, reason: "the vault holds less than that" };
  return { ok: true, day, next: { ...datum, windowDay: day, spent: before + amount } };
}

/** Lovelace still spendable today. */
export function remainingToday(datum: VaultDatum, now: number): bigint {
  const spent = utcDay(now) > datum.windowDay ? 0n : datum.spent;
  const left = datum.dailyCap - spent;
  return left > 0n ? left : 0n;
}
