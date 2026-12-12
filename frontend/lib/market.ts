// The API marketplace: each listing is a real API served by this app, paid for
// from the agent's vault. Server-side only (it reads the Blockfrost key).

export type Listing = {
  id: string;
  name: string;
  category: "Chain data" | "Fees" | "Staking";
  about: string;
  priceLovelace: string;
  /** Which allowlisted recipient collects the money; -1 means the provider is not on the list. */
  payee: number;
  path: string; // Blockfrost path that produces the answer
};

export const LISTINGS: Listing[] = [
  { id: "latest-block", name: "Latest block", category: "Chain data", about: "Height, slot, size and transaction count of the newest preprod block.", priceLovelace: "1000000", payee: 0, path: "/blocks/latest" },
  { id: "epoch", name: "Current epoch", category: "Chain data", about: "Start, end, blocks and fees of the running epoch.", priceLovelace: "1500000", payee: 1, path: "/epochs/latest" },
  { id: "fees", name: "Protocol parameters", category: "Fees", about: "Fee coefficients and size limits an agent needs to price a transaction.", priceLovelace: "2000000", payee: 0, path: "/epochs/latest/parameters" },
  { id: "network", name: "Network supply", category: "Chain data", about: "Circulating, locked and total ADA, and the live stake.", priceLovelace: "1000000", payee: 1, path: "/network" },
  { id: "pools", name: "Stake pools", category: "Staking", about: "A page of stake pool IDs. This provider has not been approved by the owner.", priceLovelace: "1000000", payee: -1, path: "/pools?count=5" },
];

/** A provider the owner never approved: a valid preprod address that is not on the allowlist. */
const UNAPPROVED = "addr_test1wz5ptzjh5vzdy0kmapje7tp4v0usdxvkdf4lsp42zykyyrcnpxw6p";

export const payTo = (l: Listing, allowlist: string[]) =>
  l.payee < 0 || allowlist.length === 0 ? UNAPPROVED : allowlist[l.payee % allowlist.length]!;

export async function fetchData(l: Listing): Promise<unknown> {
  const key = process.env.BLOCKFROST_PROJECT_ID;
  if (!key) throw new Error("BLOCKFROST_PROJECT_ID is not set on the web app");
  const res = await fetch(`https://cardano-preprod.blockfrost.io/api/v0${l.path}`, { headers: { project_id: key }, cache: "no-store" });
  if (!res.ok) throw new Error(`data source returned ${res.status}`);
  return res.json();
}
