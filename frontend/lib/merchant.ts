// A provider's sales, read from the chain. Server-side only (Blockfrost key).
import { PRO_DAYS, PRO_PRICE_LOVELACE } from "@/lib/onchain/deployment";
import { FEE } from "@/lib/onchain/vault";

export type Sale = { tx: string; at: number; lovelace: string; tokens: Record<string, string> };

type Utxo = { address: string; amount: { unit: string; quantity: string }[]; collateral?: boolean; reference?: boolean };
type TxUtxos = { inputs: Utxo[]; outputs: Utxo[] };

/** Confirmed transactions never change, so they are read once. */
const seen = new Map<string, TxUtxos>();

async function bf<T>(path: string): Promise<T | undefined> {
  const key = process.env.BLOCKFROST_PROJECT_ID;
  if (!key) throw new Error("BLOCKFROST_PROJECT_ID is not set on the web app");
  const res = await fetch(`https://cardano-preprod.blockfrost.io/api/v0${path}`, {
    headers: { project_id: key },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return undefined; // an address with no history
  if (!res.ok) throw new Error(`chain data source returned ${res.status}`);
  return res.json() as Promise<T>;
}

async function utxos(tx: string) {
  const hit = seen.get(tx);
  if (hit) return hit;
  const found = await bf<TxUtxos>(`/txs/${tx}/utxos`);
  if (!found) throw new Error("transaction not indexed yet");
  seen.set(tx, found);
  return found;
}

const history = async (address: string) =>
  (await bf<{ tx_hash: string; block_time: number }[]>(`/addresses/${address}/transactions?order=desc&count=40`)) ?? [];

const sum = (list: Utxo[], address: string) => {
  const total: Record<string, bigint> = {};
  for (const u of list) {
    if (u.address !== address || u.collateral || u.reference) continue;
    for (const a of u.amount) total[a.unit] = (total[a.unit] ?? 0n) + BigInt(a.quantity);
  }
  return total;
};

/** Payments `address` received from agent spends: a vault input and a continuing vault output. */
export async function sales(address: string, vaultAddress: string): Promise<Sale[]> {
  const out: Sale[] = [];
  for (const { tx_hash, block_time } of await history(address)) {
    const t = await utxos(tx_hash);
    if (!t.inputs.some((i) => i.address === vaultAddress && !i.reference)) continue;
    if (!t.outputs.some((o) => o.address === vaultAddress)) continue;
    const { lovelace = 0n, ...tokens } = sum(t.outputs, address);
    if (lovelace === 0n) continue;
    const isToken = Object.keys(tokens).length > 0; // then the ADA is only the output's minimum
    out.push({ tx: tx_hash, at: block_time * 1000, lovelace: isToken ? "0" : lovelace.toString(), tokens: Object.fromEntries(Object.entries(tokens).map(([u, q]) => [u, q.toString()])) });
  }
  return out;
}

/** When the address's Pro subscription ends, if it paid one in the last PRO_DAYS. */
export async function proUntil(address: string): Promise<number | undefined> {
  const oldest = Date.now() - PRO_DAYS * 86_400_000;
  for (const { tx_hash, block_time } of await history(FEE.collector)) {
    if (block_time * 1000 < oldest) break;
    const t = await utxos(tx_hash);
    if (!t.inputs.some((i) => i.address === address && !i.collateral && !i.reference)) continue;
    if ((sum(t.outputs, FEE.collector).lovelace ?? 0n) >= PRO_PRICE_LOVELACE) return block_time * 1000 + PRO_DAYS * 86_400_000;
  }
}
