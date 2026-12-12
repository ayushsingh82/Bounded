"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import type { ToolCall } from "@/components/ToolCard";
import type { AgentEvent } from "@/lib/agent";
import { spendFetch } from "@/lib/spend-fetch";
import type { VaultState } from "@/lib/vault-api";

export type Block = { kind: "text"; text: string } | { kind: "tool"; call: ToolCall };
export type Msg = { role: "user"; text: string } | { role: "assistant"; blocks: Block[] };
/** `lovelace` is in the smallest unit; `ticker` is set for token payments. */
export type Payment = { tx: string; to: string; lovelace: string; at: number; ticker?: string };

type Ctx = {
  vault?: VaultState;
  allowlist: string[];
  error?: string;
  payments: Payment[];
  record: (p: Payment) => void;
  msgs: Msg[];
  busy: boolean;
  mode?: "claude" | "demo";
  send: (text: string) => Promise<void>;
  payNow: (recipient: string, lovelace: string, asset?: "token") => Promise<string | undefined>;
};

const VaultCtx = createContext<Ctx | null>(null);
export const useVault = () => useContext(VaultCtx)!;

/** Where to link transactions. Devnet ones have no public explorer. */
export const useExplorer = () =>
  useVault().vault?.network === "preprod" ? "https://preprod.cardanoscan.io/transaction/" : undefined;

const STORE = "bounded.payments";

const plain = (m: Msg) =>
  m.role === "user" ? m.text : m.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : [])).join("\n").trim();

export function VaultProvider({ children }: { children: ReactNode }) {
  const [vault, setVault] = useState<VaultState>();
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [payments, setPayments] = useState<Payment[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"claude" | "demo">();

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/vault", { cache: "no-store" });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "vault unavailable");
      setVault(body.vault);
      setAllowlist(body.allowlist);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "vault unavailable");
    }
  }, []);

  useEffect(() => {
    try {
      setPayments(JSON.parse(localStorage.getItem(STORE) ?? "[]") as Payment[]);
    } catch {
      /* ignore a corrupt store */
    }
    refresh();
    const t = setInterval(refresh, 10_000);
    return () => clearInterval(t);
  }, [refresh]);

  const record = useCallback((p: Payment) => {
    setPayments((all) => {
      const next = [p, ...all.filter((x) => x.tx !== p.tx)].slice(0, 100);
      localStorage.setItem(STORE, JSON.stringify(next));
      return next;
    });
  }, []);

  const apply = (ev: AgentEvent) =>
    setMsgs((all) => {
      const next = all.slice();
      const last = next[next.length - 1];
      if (!last || last.role !== "assistant") return all;
      const blocks = last.blocks.slice();
      if (ev.type === "text") {
        const tail = blocks[blocks.length - 1];
        if (tail?.kind === "text") blocks[blocks.length - 1] = { kind: "text", text: tail.text + ev.delta };
        else blocks.push({ kind: "text", text: ev.delta });
      } else if (ev.type === "tool_start") {
        blocks.push({ kind: "tool", call: { id: ev.id, name: ev.name, input: ev.input, status: "running" } });
      } else if (ev.type === "tool_result") {
        const i = blocks.findIndex((b) => b.kind === "tool" && b.call.id === ev.id);
        const b = blocks[i];
        if (b?.kind === "tool") {
          blocks[i] = { kind: "tool", call: { ...b.call, status: ev.ok ? "ok" : "refused", output: ev.output } };
        }
      } else if (ev.type === "error") {
        blocks.push({ kind: "text", text: `Something went wrong: ${ev.message}` });
      }
      next[next.length - 1] = { role: "assistant", blocks };
      return next;
    });

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    const history: Msg[] = [...msgs, { role: "user", text: content }];
    setMsgs([...history, { role: "assistant", blocks: [] }]);
    setBusy(true);
    const calls = new Map<string, unknown>(); // pay inputs, to record confirmed payments
    try {
      const res = await spendFetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: history.map((m) => ({ role: m.role, content: plain(m) })).filter((m) => m.content.length > 0),
        }),
      });
      if (!res.ok || !res.body) throw new Error(`chat failed (${res.status})`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as AgentEvent;
          if (ev.type === "mode") {
            setMode(ev.mode);
            continue;
          }
          if (ev.type === "tool_start" && ev.name === "pay") calls.set(ev.id, ev.input);
          if (ev.type === "tool_result" && ev.ok && calls.has(ev.id)) {
            const i = calls.get(ev.id) as { recipient: string; lovelace: string };
            record({ tx: (ev.output as { txHash: string }).txHash, to: i.recipient, lovelace: i.lovelace, at: Date.now() });
          }
          apply(ev);
        }
      }
    } catch (e) {
      apply({ type: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  /** Direct payment from the Recipients page. Returns the refusal reason, if any. */
  const payNow = async (recipient: string, lovelace: string, asset?: "token") => {
    try {
      const r = await spendFetch("/api/pay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient, lovelace, asset }),
      });
      const body = await r.json();
      if (!r.ok) return String(body.error ?? "payment failed");
      record({ tx: body.txHash, to: recipient, lovelace, at: Date.now(), ticker: asset ? vault?.token?.ticker : undefined });
      return undefined;
    } catch {
      return "payment failed: no response";
    } finally {
      refresh();
    }
  };

  return (
    <VaultCtx.Provider value={{ vault, allowlist, error, payments, record, msgs, busy, mode, send, payNow }}>
      {children}
    </VaultCtx.Provider>
  );
}
