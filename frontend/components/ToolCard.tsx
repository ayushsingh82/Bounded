"use client";

import { useState } from "react";

import { useExplorer } from "@/components/app/VaultContext";
import { ada, short } from "@/lib/format";

export type ToolCall = {
  id: string;
  name: string;
  input: unknown;
  status: "running" | "ok" | "refused";
  output?: unknown;
};

const LABEL: Record<string, string> = {
  get_vault: "Checked the vault",
  list_allowlist: "Read the allowlist",
  pay: "Payment",
};

function summary(t: ToolCall): string {
  const o = (t.output ?? {}) as Record<string, string>;
  const i = (t.input ?? {}) as Record<string, string>;
  if (t.name === "pay") {
    const what = `${ada(i.lovelace)} ADA → ${short(i.recipient ?? "", 14, 6)}`;
    return t.status === "running" ? what : t.status === "ok" ? what : `refused · ${o.error ?? ""}`;
  }
  if (t.status !== "ok") return t.status === "running" ? "working…" : String(o.error ?? "failed");
  if (t.name === "get_vault") return `${ada(o.remainingTodayLovelace)} ADA left today`;
  if (t.name === "list_allowlist") return `${(t.output as { recipients?: string[] }).recipients?.length ?? 0} recipients`;
  return "";
}

export function ToolCard({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);
  const explorer = useExplorer();
  const out = (call.output ?? {}) as Record<string, string>;
  return (
    <div className={`tool ${open ? "open" : ""} ${call.status === "refused" ? "refused" : ""}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        {call.status === "running" ? (
          <span className="spin" />
        ) : call.status === "ok" ? (
          <span className="ok">✓</span>
        ) : (
          <span className="bad">✕</span>
        )}
        <span>{LABEL[call.name] ?? call.name}</span>
        <span className="sum">{summary(call)}</span>
        <span className="chev">›</span>
      </button>
      {call.name === "pay" && call.status === "ok" && out.txHash && (
        <div className="receipt">
          <span className="ok">Confirmed on chain</span>
          <span className="mono">{short(out.txHash, 10, 8)}</span>
          {explorer && (
            <a href={`${explorer}${out.txHash}`} target="_blank" rel="noreferrer">
              view ↗
            </a>
          )}
        </div>
      )}
      {open && (
        <pre>
          {call.name}({JSON.stringify(call.input)}){"\n\n"}
          {call.output === undefined ? "…" : JSON.stringify(call.output, null, 2)}
        </pre>
      )}
    </div>
  );
}
