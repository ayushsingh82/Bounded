import { denied } from "@/lib/access";
import { runAgent, type ChatTurn } from "@/lib/agent";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // a payment waits for the chain to confirm

export async function POST(req: Request) {
  const no = denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => null)) as { messages?: ChatTurn[] } | null;
  const messages = (body?.messages ?? []).filter(
    (m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length > 0,
  );
  if (messages.length === 0 || messages[messages.length - 1]!.role !== "user") {
    return Response.json({ error: "send at least one user message" }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for await (const ev of runAgent(messages.slice(-20))) {
        controller.enqueue(encoder.encode(JSON.stringify(ev) + "\n"));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
