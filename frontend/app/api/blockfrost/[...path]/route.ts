// A narrow proxy to preprod Blockfrost, so the browser can build and send
// transactions while the project id stays on the server.
export const dynamic = "force-dynamic";

const ALLOWED = /^(blocks|addresses|epochs|txs|accounts|scripts|assets|genesis|network|tx\/submit|utils\/txs\/evaluate)(\/|$)/;

async function proxy(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const key = process.env.BLOCKFROST_PROJECT_ID;
  if (!key) return Response.json({ error: "BLOCKFROST_PROJECT_ID is not set on the web app" }, { status: 503 });
  const path = (await ctx.params).path.join("/");
  if (!ALLOWED.test(path) || path.includes("..")) return Response.json({ error: "not allowed" }, { status: 403 });

  const headers: Record<string, string> = { project_id: key };
  const type = req.headers.get("content-type");
  if (type) headers["content-type"] = type;
  const res = await fetch(`https://cardano-preprod.blockfrost.io/api/v0/${path}${new URL(req.url).search}`, {
    method: req.method,
    headers,
    body: req.method === "POST" ? await req.arrayBuffer() : undefined,
    cache: "no-store",
  });
  return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
}

export { proxy as GET, proxy as POST };
