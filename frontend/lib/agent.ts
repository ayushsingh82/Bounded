import Anthropic from "@anthropic-ai/sdk";

import { ada, toLovelace } from "./format";
import { getAllowlist, getVault, pay } from "./vault-api";

/** What the chat route streams to the browser, one JSON object per line. */
export type AgentEvent =
  | { type: "mode"; mode: "claude" | "demo" }
  | { type: "text"; delta: string }
  | { type: "tool_start"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; ok: boolean; output: unknown }
  | { type: "error"; message: string }
  | { type: "done" };

export type ChatTurn = { role: "user" | "assistant"; content: string };

const SYSTEM = `You are an AI agent that manages payments from a Bounded vault on Cardano.
The vault is a smart-contract wallet. Its owner set the rules and the blockchain enforces them: a daily spending cap, a list of allowed recipients, an expiry date, and a pause switch. You cannot change or bypass these rules, and you should never try to.

Tools:
- get_vault: the vault's balance, daily cap, what is spent today and what is left.
- list_allowlist: the recipient addresses you are allowed to pay.
- pay: send ADA from the vault to an allowed recipient. Amounts are in lovelace (1 ADA = 1,000,000 lovelace).

Rules of conduct:
- Call get_vault before paying so you know what is left today.
- Only pay addresses from list_allowlist. If the user names an address that is not on it, say so instead of trying.
- If a payment is refused, report the reason plainly. Do not try tricks to get around a limit.
- Keep replies short. Show amounts in ADA. Quote the transaction hash after a successful payment.`;

const TOOLS: Anthropic.Tool[] = [
  {
    name: "get_vault",
    description: "Read the vault: balance, daily cap, spent today, remaining today, expiry, paused state.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_allowlist",
    description: "List the recipient addresses the agent is allowed to pay.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pay",
    description: "Pay ADA from the vault to an allowed recipient. The chain refuses anything outside the vault's rules.",
    input_schema: {
      type: "object",
      properties: {
        recipient: { type: "string", description: "Bech32 address, taken from list_allowlist." },
        lovelace: { type: "string", description: 'Amount in lovelace as a whole number string, e.g. "2000000" for 2 ADA.' },
      },
      required: ["recipient", "lovelace"],
      additionalProperties: false,
    },
  },
];

type ToolOutcome = { ok: boolean; output: unknown };

async function runTool(name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  if (name === "get_vault") {
    const r = await getVault();
    return r.ok ? { ok: true, output: r.data } : { ok: false, output: { error: r.error } };
  }
  if (name === "list_allowlist") {
    const r = await getAllowlist();
    return r.ok ? { ok: true, output: r.data } : { ok: false, output: { error: r.error } };
  }
  if (name === "pay") {
    const r = await pay(String(input.recipient ?? ""), String(input.lovelace ?? ""));
    return r.ok ? { ok: true, output: r.data } : { ok: false, output: { error: r.error, status: r.status } };
  }
  return { ok: false, output: { error: `unknown tool ${name}` } };
}

// ------------------------------- Claude agent --------------------------------

async function* claudeAgent(history: ChatTurn[]): AsyncGenerator<AgentEvent> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5";
  const messages: Anthropic.MessageParam[] = history.map((t) => ({ role: t.role, content: t.content }));

  for (let turn = 0; turn < 6; turn++) {
    const stream = client.messages.stream({ model, max_tokens: 1024, system: SYSTEM, tools: TOOLS, messages });
    for await (const ev of stream) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        yield { type: "text", delta: ev.delta.text };
      }
    }
    const final = await stream.finalMessage();
    messages.push({ role: "assistant", content: final.content });
    if (final.stop_reason !== "tool_use") return;

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of final.content) {
      if (block.type !== "tool_use") continue;
      const input = (block.input ?? {}) as Record<string, unknown>;
      yield { type: "tool_start", id: block.id, name: block.name, input };
      const out = await runTool(block.name, input);
      yield { type: "tool_result", id: block.id, ok: out.ok, output: out.output };
      results.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: JSON.stringify(out.output),
        is_error: !out.ok,
      });
    }
    messages.push({ role: "user", content: results });
  }
}

// -------------------------------- demo agent ---------------------------------
// No API key needed. Understands: status, allowlist, "pay 2 ada to 1" (a number
// picks from the allowlist) or "pay 2 ada to addr1...".

let nextId = 0;
const newId = () => `demo_${Date.now()}_${nextId++}`;

async function* demoAgent(history: ChatTurn[]): AsyncGenerator<AgentEvent> {
  const text = (history[history.length - 1]?.content ?? "").trim();
  const lower = text.toLowerCase();

  async function* call(name: string, input: Record<string, unknown>): AsyncGenerator<AgentEvent, ToolOutcome> {
    const id = newId();
    yield { type: "tool_start", id, name, input };
    const out = await runTool(name, input);
    yield { type: "tool_result", id, ok: out.ok, output: out.output };
    return out;
  }

  const payMatch = /pay\s+([\d.]+)\s*(?:ada)?\s*(?:to\s+)?(?:recipient\s+|#)?(\S+)/i.exec(text);
  if (payMatch) {
    const amount = toLovelace(payMatch[1]!);
    if (amount === undefined) {
      yield { type: "text", delta: "I couldn't read that amount. Try `pay 2 ada to 1`." };
      return;
    }
    let target = payMatch[2]!;
    if (/^\d+$/.test(target)) {
      const list = yield* call("list_allowlist", {});
      const recipients = ((list.output as { recipients?: string[] }).recipients ?? []);
      const picked = recipients[Number(target) - 1];
      if (!picked) {
        yield { type: "text", delta: `There is no recipient number ${target} on the allowlist.` };
        return;
      }
      target = picked;
    }
    const out = yield* call("pay", { recipient: target, lovelace: amount.toString() });
    yield {
      type: "text",
      delta: out.ok
        ? `Paid ${ada(amount)} ADA. The vault has ${ada((out.output as { remainingTodayLovelace: string }).remainingTodayLovelace)} ADA left to spend today.`
        : `The vault refused that payment: ${(out.output as { error: string }).error}`,
    };
    return;
  }
  if (/allow|recipient|who can/.test(lower)) {
    const out = yield* call("list_allowlist", {});
    const n = ((out.output as { recipients?: string[] }).recipients ?? []).length;
    yield { type: "text", delta: out.ok ? `I can pay ${n} recipient${n === 1 ? "" : "s"}.` : "I couldn't read the allowlist." };
    return;
  }
  if (/status|balance|vault|left|cap|spent|how much/.test(lower)) {
    const out = yield* call("get_vault", {});
    const v = out.output as { remainingTodayLovelace?: string; dailyCapLovelace?: string };
    yield {
      type: "text",
      delta: out.ok && v.dailyCapLovelace
        ? `I can still spend ${ada(v.remainingTodayLovelace)} of ${ada(v.dailyCapLovelace)} ADA today.`
        : "I couldn't read the vault.",
    };
    return;
  }
  yield {
    type: "text",
    delta:
      "I'm the built-in demo agent (no Anthropic key is set). Try **status**, **allowlist**, or **pay 2 ada to 1**.",
  };
}

export async function* runAgent(history: ChatTurn[]): AsyncGenerator<AgentEvent> {
  const useClaude = Boolean(process.env.ANTHROPIC_API_KEY);
  yield { type: "mode", mode: useClaude ? "claude" : "demo" };
  try {
    yield* useClaude ? claudeAgent(history) : demoAgent(history);
  } catch (e) {
    yield { type: "error", message: e instanceof Error ? e.message : String(e) };
  }
  yield { type: "done" };
}
