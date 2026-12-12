import { getAllowlist, getVault } from "@/lib/vault-api";

export const dynamic = "force-dynamic";

export async function GET() {
  const [vault, allow] = await Promise.all([getVault(), getAllowlist()]);
  if (!vault.ok) return Response.json({ error: vault.error }, { status: 502 });
  return Response.json({ vault: vault.data, allowlist: allow.ok ? allow.data.recipients : [] });
}
