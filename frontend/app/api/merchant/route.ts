import { LISTINGS, payTo } from "@/lib/market";
import { proUntil, sales } from "@/lib/merchant";
import { getAllowlist, getVault } from "@/lib/vault-api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const FREE_ROWS = 5;

/** Sales of one provider address. All of it is public chain data; Pro pays for the analysis. */
export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get("address") ?? "";
  if (!/^addr_test1[0-9a-z]{40,110}$/.test(address)) return Response.json({ error: "enter a preprod address" }, { status: 400 });
  const vault = await getVault();
  if (!vault.ok) return Response.json({ error: vault.error }, { status: 502 });
  const allow = await getAllowlist();
  const list = allow.ok ? allow.data.recipients : [];

  try {
    const [all, until] = await Promise.all([sales(address, vault.data.vaultAddress), proUntil(address)]);
    const total = all.reduce((n, s) => n + BigInt(s.lovelace), 0n);
    return Response.json({
      approved: list.includes(address),
      apis: LISTINGS.filter((l) => payTo(l, list) === address).map((l) => ({ name: l.name, priceLovelace: l.priceLovelace })),
      count: all.length,
      totalLovelace: total.toString(),
      proUntil: until ?? null,
      sales: until ? all : all.slice(0, FREE_ROWS),
    });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "could not read the chain" }, { status: 502 });
  }
}
