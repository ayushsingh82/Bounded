import { denied } from "@/lib/access";
import { fetchData, LISTINGS, payTo } from "@/lib/market";
import { getAllowlist, pay } from "@/lib/vault-api";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // a payment waits for the chain to confirm

type Ctx = { params: Promise<{ id: string }> };
const find = async (ctx: Ctx) => {
  const { id } = await ctx.params;
  return LISTINGS.find((l) => l.id === id);
};

/** Asking without paying gets the price, as HTTP 402 Payment Required. */
export async function GET(_req: Request, ctx: Ctx) {
  const l = await find(ctx);
  if (!l) return Response.json({ error: "no such API" }, { status: 404 });
  const allow = await getAllowlist();
  return Response.json(
    { error: "payment required", priceLovelace: l.priceLovelace, payTo: payTo(l, allow.ok ? allow.data.recipients : []), network: "preprod" },
    { status: 402 },
  );
}

/** Buy one call: pay from the vault, then answer. Refused payments get no data. */
export async function POST(req: Request, ctx: Ctx) {
  const no = denied(req);
  if (no) return no;
  const l = await find(ctx);
  if (!l) return Response.json({ error: "no such API" }, { status: 404 });
  const allow = await getAllowlist();
  if (!allow.ok) return Response.json({ error: allow.error }, { status: 502 });

  // Check the data source before taking the money.
  try {
    await fetchData(l);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "data source unavailable" }, { status: 503 });
  }

  const paid = await pay(payTo(l, allow.data.recipients), l.priceLovelace);
  if (!paid.ok) return Response.json({ error: paid.error }, { status: paid.status || 502 });
  try {
    return Response.json({ payment: paid.data, data: await fetchData(l) });
  } catch {
    return Response.json({ payment: paid.data, data: null, error: "paid, but the data source failed" }, { status: 502 });
  }
}
