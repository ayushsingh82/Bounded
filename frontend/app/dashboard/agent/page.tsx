"use client";

import { useEffect, useRef, useState } from "react";

import { useVault } from "@/components/app/VaultContext";
import { Logo } from "@/components/Logo";
import { Inline } from "@/components/Markdown";
import { ToolCard } from "@/components/ToolCard";

const SUGGESTIONS = [
  "How much can you still spend today?",
  "Who are you allowed to pay?",
  "Pay 2 ADA to recipient 1",
  "Pay 5000 ADA to recipient 1",
];

export default function Agent() {
  const { msgs, busy, mode, send } = useVault();
  const [input, setInput] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [msgs]);

  const submit = (text: string) => {
    if (busy) return;
    setInput("");
    void send(text);
  };

  return (
    <div className="chat">
      <div className="scroll" ref={scroller}>
        <div className="col">
          {msgs.length === 0 && (
            <div className="hello">
              <h2>An agent with a budget</h2>
              <p className="sub" style={{ margin: "10px auto 0" }}>Ask it to pay someone. The vault&apos;s rules decide what goes through.</p>
              <div className="chips">
                {SUGGESTIONS.map((s) => <button key={s} onClick={() => submit(s)}>{s}</button>)}
              </div>
            </div>
          )}
          {msgs.map((m, i) =>
            m.role === "user" ? (
              <div className="msg user" key={i}><div>{m.text}</div></div>
            ) : (
              <div className="msg bot" key={i}>
                <Logo size={28} />
                <div className="body">
                  {m.blocks.map((b, j) =>
                    b.kind === "text" ? <p key={j}><Inline text={b.text} /></p> : <ToolCard key={b.call.id} call={b.call} />,
                  )}
                  {busy && i === msgs.length - 1 && m.blocks.length === 0 && <span className="spin" style={{ display: "inline-block" }} />}
                </div>
              </div>
            ),
          )}
        </div>
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(input); }}>
        <textarea
          rows={1}
          value={input}
          placeholder={mode === "demo" ? "Try: pay 2 ada to 1" : "Ask the agent to pay someone…"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit(input);
            }
          }}
        />
        <button className="btn" disabled={busy || !input.trim()}>Send</button>
      </form>
      {mode === "demo" && <div className="banner" style={{ border: 0, borderTop: "1px solid #f6ddb0" }}>Demo agent: no Anthropic key is set, so it understands simple commands only.</div>}
    </div>
  );
}
