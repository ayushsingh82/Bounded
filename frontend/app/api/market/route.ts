import { LISTINGS, payTo } from "@/lib/market";
import { getAllowlist } from "@/lib/vault-api";

export const dynamic = "force-dynamic";

/** The catalogue, with each provider's address and whether the owner approved it. */
export async function GET() {
  const allow = await getAllowlist();
  const list = allow.ok ? allow.data.recipients : [];
  return Response.json({
    listings: LISTINGS.map(({ path: _, ...l }) => ({ ...l, address: payTo({ ...l, path: _ }, list), approved: l.payee >= 0 && list.length > 0 })),
  });
}
