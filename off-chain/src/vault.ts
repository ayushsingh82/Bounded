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

// -------------------------------- contract -----------------------------------

function vaultCompiledCode(): string {
  if (bundledBlueprint === null) {
    throw new Error("No blueprint bundled. Run `just build` at the project root first.");
  }
  return findValidator(bundledBlueprint, "vault.spend");
}

const lovelaceOf = (utxo: UTxO): bigint =>
  BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

export type VaultContractInput = {
  provider: VaultProvider;
  network: NetworkInput;
  /** The wallet that pays fees and signs: the owner for owner actions, the agent for spends. */
  wallet: TxWallet;
  /** The Settings instance whose `pause_protocol` flag freezes agent spends. */
  settings: SettingsRef;
};

export class VaultContract {
  private readonly provider: VaultProvider;
  private readonly wallet: TxWallet;
  private readonly settings: SettingsRef;
  private readonly builder: TxBuilder;
  private readonly code: string;

  constructor(input: VaultContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.code = applyParamsToScript(
      vaultCompiledCode(),
      [input.settings.policyId, input.settings.tokenName],
    );
  }

  /** The parameterised vault script and its address. */
  scripts() {
    return {
      code: this.code,
      address: this.builder.scriptAddress({ code: this.code, version: LANGUAGE_VERSION }),
    };
  }

  /** Vault UTxOs at the script address, optionally narrowed by owner and agent. */
  async findVaults(filter: { owner?: string; agent?: string } = {}): Promise<VaultUtxo[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts().address);
    const found: VaultUtxo[] = [];
    for (const utxo of utxos) {
      if (utxo.output.plutusData === undefined) continue;
      let datum: VaultDatum;
      try {
        datum = decodeDatum(utxo.output.plutusData);
      } catch {
        continue; // not a vault UTxO (someone sent something else here)
      }
      if (filter.owner && datum.owner !== filter.owner) continue;
      if (filter.agent && datum.agent !== filter.agent) continue;
      found.push({ utxo, datum, lovelace: lovelaceOf(utxo) });
    }
    return found;
  }

  private async walletKeyHash(): Promise<string> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const { pubKeyHash } = deserializeAddress(changeAddress);
    if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
    return pubKeyHash;
  }

  /** Create a vault: lock `lovelace` with the owner's rules. The wallet is the owner. */
  async create(rules: VaultRules, lovelace: bigint, now?: number): Promise<BuiltTx> {
    const t = now ?? (await chainTime(this.provider));
    const datum: VaultDatum = {
      owner: await this.walletKeyHash(),
      agent: rules.agentKeyHash,
      dailyCap: rules.dailyCap,
      windowDay: utcDay(t),
      spent: 0n,
      allowlistRoot: allowlistRoot(rules.allowlist),
      expiry: BigInt(rules.expiry),
    };
    return this.builder.build(
      [
        output({
          address: this.scripts().address,
          value: { lovelace },
          datum: { type: "inline", data: encodeDatum(datum) },
          label: "vault",
        }),
      ],
      { payer: this.wallet },
    );
  }

  /**
   * Agent spend: pay `amount` lovelace to an allowlisted `recipient`. The wallet
   * must be the agent's. Returns the built, UNSIGNED transaction and the vault's
   * next datum.
   */
  async agentSpend(
    vault: VaultUtxo,
    allowlist: string[],
    recipient: string,
    amount: bigint,
    now?: number,
  ): Promise<{ built: BuiltTx; next: VaultDatum }> {
    const t = now ?? (await chainTime(this.provider));
    let proof: ProofStep[] | undefined;
    try {
      proof = allowlistProof(allowlist, recipient);
    } catch {
      proof = undefined;
    }
    const plan = planSpend(vault.datum, vault.lovelace, proof !== undefined, amount, t);
    if (!plan.ok || proof === undefined) {
      throw new Error(plan.ok ? "recipient is not on the allowlist" : plan.reason);
    }
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settings);
    if (settingsUtxo === undefined) {
      throw new Error(`Settings UTxO not found at ${this.settings.address}`);
    }

    const built = await this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: { code: this.code, version: LANGUAGE_VERSION },
          redeemer: { data: agentSpendRedeemer(recipient, amount, proof) },
          label: "vault",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        output({
          address: vault.utxo.output.address,
          value: { lovelace: vault.lovelace - amount },
          datum: { type: "inline", data: encodeDatum(plan.next) },
          label: "vault-next",
        }),
        output({ address: recipient, value: { lovelace: amount }, label: "recipient" }),
        guard.pubKey({ keyHash: vault.datum.agent }),
        validity({ from: t, until: Math.min(t + SPEND_TTL_MS, Number(vault.datum.expiry)) }),
      ],
      { payer: this.wallet },
    );
    return { built, next: plan.next };
  }

  /** Owner: take everything out of the vault. Works while paused and after expiry. */
  async ownerWithdraw(vault: VaultUtxo): Promise<BuiltTx> {
    return this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: { code: this.code, version: LANGUAGE_VERSION },
          redeemer: { data: ownerRedeemer() },
          label: "vault",
        }),
        guard.pubKey({ keyHash: vault.datum.owner }),
      ],
      { payer: this.wallet },
    );
  }

  /**
   * Owner: change the rules, keeping the funds in the vault. Giving a new
   * `agentKeyHash` revokes the old agent immediately. The spend counter resets.
   */
  async ownerUpdate(
    vault: VaultUtxo,
    changes: Partial<VaultRules>,
    now?: number,
  ): Promise<BuiltTx> {
    const t = now ?? (await chainTime(this.provider));
    const next: VaultDatum = {
      ...vault.datum,
      agent: changes.agentKeyHash ?? vault.datum.agent,
      dailyCap: changes.dailyCap ?? vault.datum.dailyCap,
      allowlistRoot: changes.allowlist
        ? allowlistRoot(changes.allowlist)
        : vault.datum.allowlistRoot,
      expiry: changes.expiry !== undefined ? BigInt(changes.expiry) : vault.datum.expiry,
      windowDay: utcDay(t),
      spent: 0n,
    };
    return this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: { code: this.code, version: LANGUAGE_VERSION },
          redeemer: { data: ownerRedeemer() },
          label: "vault",
        }),
        output({
          address: vault.utxo.output.address,
          value: { lovelace: vault.lovelace },
          datum: { type: "inline", data: encodeDatum(next) },
          label: "vault-next",
        }),
        guard.pubKey({ keyHash: vault.datum.owner }),
      ],
      { payer: this.wallet },
    );
  }
}
