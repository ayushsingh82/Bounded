"use client";

import { useState } from "react";

import { useVault } from "@/components/app/VaultContext";
import { ada, short, toLovelace } from "@/lib/format";

/** Pay an approved recipient from the overview, including a button that tries to break the cap. */
export function QuickPay() {
  const { allowlist, vault, payNow } = useVault();
  const [to, setTo] = useState(0);
  const [amount, setAmount] = useState("2");
  const [state, setState] = useState<{ busy?: boolean; error?: string; paid?: string }>({});

  const address = allowlist[to];
  const lovelace = toLovelace(amount);
  const overCap = ada(BigInt(vault?.dailyCapLovelace ?? "0") + 1_000_000n).replaceAll(",", "");

  return (
    <form
      className="quick"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!address || !lovelace) return;
        setState({ busy: true });
        const error = await payNow(address, lovelace.toString());
        setState(error ? { error } : { paid: amount });
      }}
    >
      <label>To</label>
      <div className="choices">
        {allowlist.map((a, i) => (
          <button type="button" key={a} aria-pressed={to === i} onClick={() => { setTo(i); setState({}); }} title={a}>
            <b>Recipient {i + 1}</b>
            <span className="mono">{short(a, 10, 6)}</span>
          </button>
        ))}
      </div>
      <label htmlFor="quick-amount">Amount (ADA)</label>
      <div className="choices">
        {["1", "2", "5"].map((a) => (
          <button type="button" key={a} aria-pressed={amount === a} onClick={() => { setAmount(a); setState({}); }}>{a}</button>
        ))}
        <button type="button" className="risky" aria-pressed={amount === overCap} onClick={() => { setAmount(overCap); setState({}); }}>Over the cap</button>
        <input id="quick-amount" className="field" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setState({}); }} />
      </div>
      <button className="btn" disabled={!address || !lovelace || state.busy}>{state.busy ? "Confirming on chain…" : "Send payment →"}</button>
      <div aria-live="polite">
        {state.error && <p className="result no">✕ Refused: {state.error.replace(/(\d+) lovelace/, (_, n: string) => `${ada(n)} ADA`)}</p>}
        {state.paid && <p className="result yes">✓ {state.paid} ADA paid and confirmed.</p>}
      </div>
    </form>
  );
}
