import { timingSafeEqual } from "node:crypto";

/**
 * Guards the routes that can spend. With ACCESS_CODE unset (local use) they are
 * open; set it on a public deployment so strangers cannot spend from the vault.
 */
export function denied(req: Request): Response | undefined {
  const code = process.env.ACCESS_CODE;
  if (!code) return;
  const given = Buffer.from(req.headers.get("x-access-code") ?? "");
  const want = Buffer.from(code);
  if (given.length === want.length && timingSafeEqual(given, want)) return;
  return Response.json({ error: "access code needed to spend from this vault", needsCode: true }, { status: 401 });
}
