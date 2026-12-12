import { denied } from "@/lib/access";
import { pay } from "@/lib/vault-api";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // a payment waits for the chain to confirm

export async function POST(req: Request) {
  const no = denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => null)) as { recipient?: unknown; lovelace?: unknown; asset?: unknown } | null;
  const { recipient, lovelace, asset } = body ?? {};
  if (typeof recipient !== "string" || typeof lovelace !== "string" || !/^[0-9]{1,15}$/.test(lovelace)) {
    return Response.json({ error: "send a recipient address and a whole lovelace amount" }, { status: 400 });
  }
  const r = await pay(recipient, lovelace, asset === "token" ? "token" : undefined);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status || 502 });
  return Response.json(r.data);
}
