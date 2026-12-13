// COPIED from off-chain/src by scripts/sync-onchain.mjs. Do not edit here.
import {
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  type Data,
  type NetworkInput,
  type UTxO,
  mConStr0,
  mConStr1,
  mConStr2,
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
} from "./chain";
import { addressData, allowlistProof, allowlistRoot, type ProofStep } from "./merkle";
import { chainTime } from "./settings";

// Off-chain bindings for the agent spending vault (on-chain/validators/vault.ak).
// Framework-agnostic and free of Node-only imports, like ./chain.ts.

export const DAY_MS = 86_400_000;

/**
 * How long an agent spend transaction stays valid (ms). Kept short: a node can
 * only convert times to slots a limited way ahead of its tip (a few minutes on
 * a devnet with 10-minute epochs).
 */
export const SPEND_TTL_MS = 180_000;

/**
 * The protocol fee, fixed into the vault script. Changing either value changes
 * the script address.
 */
export const FEE: FeeConfig = {
  collector: "addr_test1qz9qd6lw9er0vqxcftacxdyr97lg3r90t4ujlhuxzpnurv260pdl9tryjup6xhq6tdxzpjr93aw29kyeyn72pdgj7wlshp9lqz",
  bps: 100n, // 1%
};

/** Fees are recorded in the vault and can be paid out from this amount up. */
export const MIN_FEE_PAYOUT = 1_000_000n;

export type FeeConfig = { collector: string; bps: bigint };

/** ADA locked alongside a token vault; its UTxO cannot exist without some. */
export const TOKEN_VAULT_LOVELACE = 3_000_000n;

/** The vault's on-chain state (its inline datum). */
export type VaultDatum = {
  owner: string; // payment key hash, hex
  agent: string; // payment key hash, hex
  dailyCap: bigint; // lovelace per UTC day
  windowDay: bigint; // UTC day index `spent` refers to
  spent: bigint; // lovelace spent during `windowDay`
  allowlistRoot: string; // hex
  expiry: bigint; // POSIX ms
  feesDue: bigint; // owed to the fee collector, in the vault's asset
  assetPolicy: string; // hex; empty means ADA
  assetName: string; // hex; empty means ADA
};

/** `amount` is how much of the vault's asset it holds; `lovelace` its ADA. */
export type VaultUtxo = { utxo: UTxO; datum: VaultDatum; lovelace: bigint; amount: bigint };

/** A native token as `policy id + hex asset name`, or "" for ADA. */
export const unitOf = (d: Pick<VaultDatum, "assetPolicy" | "assetName">): string => d.assetPolicy + d.assetName;

/** What the owner chooses when creating or updating a vault. */
export type VaultRules = {
  agentKeyHash: string;
  dailyCap: bigint;
  /** Bech32 addresses the agent may pay. */
  allowlist: string[];
  /** POSIX ms after which the agent can no longer spend. */
  expiry: number;
  /** Native token the vault pays in (policy id + hex name). Leave out for ADA. Fixed once created. */
  unit?: string;
};

export const utcDay = (ms: number): bigint => BigInt(Math.floor(ms / DAY_MS));

// ------------------------------- encoding ------------------------------------

export function encodeDatum(d: VaultDatum): Data {
  return mConStr0([d.owner, d.agent, d.dailyCap, d.windowDay, d.spent, d.allowlistRoot, d.expiry, d.feesDue, d.assetPolicy, d.assetName]);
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
  if (f.length !== 10) throw new Error("Not a vault datum (expected 10 fields)");
  return {
    owner: bytes(0),
    agent: bytes(1),
    dailyCap: int(2),
    windowDay: int(3),
    spent: int(4),
    allowlistRoot: bytes(5),
    expiry: int(6),
    feesDue: int(7),
    assetPolicy: bytes(8),
    assetName: bytes(9),
  };
}

const proofData = (proof: ProofStep[]): Data =>
  proof.map((s) => mConStr0([s.sibling, s.siblingOnLeft ? mConStr1([]) : mConStr0([])]));

/** Redeemer `AgentSpend { recipient, amount, proof }`. */
export const agentSpendRedeemer = (recipient: string, amount: bigint, proof: ProofStep[]): Data =>
  mConStr0([addressData(recipient), amount, proofData(proof)]);

/** Redeemer `OwnerAction`. */
export const ownerRedeemer = (): Data => mConStr1([]);

/** Redeemer `CollectFees`. */
export const collectRedeemer = (): Data => mConStr2([]);

// ------------------------------- pure rules ----------------------------------

export type SpendPlan =
  | { ok: true; next: VaultDatum; day: bigint }
  | { ok: false; reason: string };

/** An amount in ADA or whole tokens (both have 6 decimals here), e.g. 8000000 -> "8". */
const wholeUnits = (v: bigint) => `${v / 1_000_000n}.${String(v % 1_000_000n).padStart(6, "0")}`.replace(/\.?0+$/, "");

/** "ADA", or the vault token's name. */
const tickerOf = (datum: VaultDatum) =>
  unitOf(datum) ? Buffer.from(datum.assetName, "hex").toString("utf8") || "tokens" : "ADA";

/**
 * The same checks the validator makes, evaluated off-chain, to give a clear
 * error before a transaction is built. The chain remains the only authority.
 */
export function planSpend(
  datum: VaultDatum,
  held: bigint,
  recipientInAllowlist: boolean,
  amount: bigint,
  now: number,
  feeBps: bigint = FEE.bps,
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
      reason: `over the daily cap: ${wholeUnits(datum.dailyCap - before)} ${tickerOf(datum)} left today`,
    };
  }
  const feesDue = datum.feesDue + (amount * feeBps) / 10_000n;
  if (held - amount < feesDue) return { ok: false, reason: "the vault holds less than that plus the fees it owes" };
  return { ok: true, day, next: { ...datum, windowDay: day, spent: before + amount, feesDue } };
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

const quantityOf = (utxo: UTxO, unit: string): bigint =>
  BigInt(utxo.output.amount.find((a) => a.unit === (unit || "lovelace"))?.quantity ?? "0");

/** An output of `amount` of the vault's asset. Without `lovelace`, a token output gets the minimum ADA. */
const assetValue = (unit: string, amount: bigint, lovelace?: bigint): { lovelace?: bigint } & Record<string, bigint> => {
  if (!unit) return { lovelace: amount };
  const value: Record<string, bigint> = {};
  if (lovelace !== undefined) value.lovelace = lovelace;
  if (amount > 0n) value[unit] = amount;
  return value;
};

export type VaultContractInput = {
  provider: VaultProvider;
  network: NetworkInput;
  /** The wallet that pays fees and signs: the owner for owner actions, the agent for spends. */
  wallet: TxWallet;
  /** The Settings instance whose `pause_protocol` flag freezes agent spends. */
  settings: SettingsRef;
  /** Defaults to the published protocol fee. */
  fee?: FeeConfig;
};

export class VaultContract {
  private readonly provider: VaultProvider;
  private readonly wallet: TxWallet;
  private readonly settings: SettingsRef;
  private readonly builder: TxBuilder;
  private readonly code: string;
  readonly fee: FeeConfig;
  private readonly collectorKeyHash: string;

  constructor(input: VaultContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.fee = input.fee ?? FEE;
    this.collectorKeyHash = deserializeAddress(this.fee.collector).pubKeyHash;
    this.code = applyParamsToScript(vaultCompiledCode(), [
      input.settings.policyId,
      input.settings.tokenName,
      this.collectorKeyHash,
      this.fee.bps,
    ]);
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
      found.push({ utxo, datum, lovelace: quantityOf(utxo, ""), amount: quantityOf(utxo, unitOf(datum)) });
    }
    return found;
  }

  private async walletKeyHash(): Promise<string> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const { pubKeyHash } = deserializeAddress(changeAddress);
    if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
    return pubKeyHash;
  }

  /** Create a vault: lock `amount` of its asset with the owner's rules. The wallet is the owner. */
  async create(rules: VaultRules, amount: bigint, now?: number): Promise<BuiltTx> {
    const unit = rules.unit ?? "";
    const t = now ?? (await chainTime(this.provider));
    const datum: VaultDatum = {
      owner: await this.walletKeyHash(),
      agent: rules.agentKeyHash,
      dailyCap: rules.dailyCap,
      windowDay: utcDay(t),
      spent: 0n,
      allowlistRoot: allowlistRoot(rules.allowlist),
      expiry: BigInt(rules.expiry),
      feesDue: 0n,
      assetPolicy: unit.slice(0, 56),
      assetName: unit.slice(56),
    };
    return this.builder.build(
      [
        output({
          address: this.scripts().address,
          value: assetValue(unit, amount, TOKEN_VAULT_LOVELACE),
          datum: { type: "inline", data: encodeDatum(datum) },
          label: "vault",
        }),
      ],
      { payer: this.wallet },
    );
  }

  /**
   * Agent spend: pay `amount` of the vault's asset to an allowlisted `recipient`.
   * For a token, the agent wallet also supplies the ADA the output must carry. The wallet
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
    const plan = planSpend(vault.datum, vault.amount, proof !== undefined, amount, t, this.fee.bps);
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
          value: assetValue(unitOf(vault.datum), vault.amount - amount, vault.lovelace),
          datum: { type: "inline", data: encodeDatum(plan.next) },
          label: "vault-next",
        }),
        output({ address: recipient, value: assetValue(unitOf(vault.datum), amount), label: "recipient" }),
        guard.pubKey({ keyHash: vault.datum.agent }),
        validity({ from: t, until: Math.min(t + SPEND_TTL_MS, Number(vault.datum.expiry)) }),
      ],
      { payer: this.wallet },
    );
    return { built, next: plan.next };
  }

  /** Owner: take everything out of the vault. Works while paused and after expiry. Pays fees owed. */
  async ownerWithdraw(vault: VaultUtxo): Promise<BuiltTx> {
    return this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: { code: this.code, version: LANGUAGE_VERSION },
          redeemer: { data: ownerRedeemer() },
          label: "vault",
        }),
        ...(vault.datum.feesDue >= MIN_FEE_PAYOUT
          ? [output({ address: this.fee.collector, value: assetValue(unitOf(vault.datum), vault.datum.feesDue), label: "fee" })]
          : []),
        guard.pubKey({ keyHash: vault.datum.owner }),
      ],
      { payer: this.wallet },
    );
  }

  /** Fee collector: take what the vault owes. The wallet must be the collector's. */
  async collectFees(vault: VaultUtxo): Promise<BuiltTx> {
    const { feesDue } = vault.datum;
    if (feesDue < MIN_FEE_PAYOUT) throw new Error(`Only ${feesDue} lovelace owed; payout starts at ${MIN_FEE_PAYOUT}`);
    return this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: { code: this.code, version: LANGUAGE_VERSION },
          redeemer: { data: collectRedeemer() },
          label: "vault",
        }),
        output({
          address: vault.utxo.output.address,
          value: assetValue(unitOf(vault.datum), vault.amount - feesDue, vault.lovelace),
          datum: { type: "inline", data: encodeDatum({ ...vault.datum, feesDue: 0n }) },
          label: "vault-next",
        }),
        guard.pubKey({ keyHash: this.collectorKeyHash }),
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
          value: assetValue(unitOf(vault.datum), vault.amount, vault.lovelace),
          datum: { type: "inline", data: encodeDatum(next) },
          label: "vault-next",
        }),
        guard.pubKey({ keyHash: vault.datum.owner }),
      ],
      { payer: this.wallet },
    );
  }
}
