"use client";

import { useState } from "react";

import { useVault } from "@/components/app/VaultContext";
import { ada, short, toLovelace } from "@/lib/format";

/** Pay an approved recipient from the overview, including a button that tries to break the cap. */
export function QuickPay() {
  const { allowlist, vault, payNow } = useVault();
  const [to, setTo] = useState(0);
  const [amount, setAmount] = useState("2");
  const [useToken, setUseToken] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; paid?: string }>({});

  const address = allowlist[to];
  const lovelace = toLovelace(amount);
  const token = vault?.token;
  const unit = useToken && token ? token.ticker : "ADA";
  const cap = useToken && token ? token.dailyCap : vault?.dailyCapLovelace;
  const overCap = ada(BigInt(cap ?? "0") + 1_000_000n).replaceAll(",", "");

  return (
    <form
      className="quick"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!address || !lovelace) return;
        setState({ busy: true });
        const error = await payNow(address, lovelace.toString(), useToken && token ? "token" : undefined);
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
      {token && (
        <>
          <label>Currency</label>
          <div className="choices">
            <button type="button" aria-pressed={!useToken} onClick={() => { setUseToken(false); setState({}); }}>ADA</button>
            <button type="button" aria-pressed={useToken} onClick={() => { setUseToken(true); setState({}); }}>{token.ticker} (test token)</button>
          </div>
        </>
      )}
      <label htmlFor="quick-amount">Amount ({unit})</label>
      <div className="choices">
        {["1", "2", "5"].map((a) => (
          <button type="button" key={a} aria-pressed={amount === a} onClick={() => { setAmount(a); setState({}); }}>{a}</button>
        ))}
        <button type="button" className="risky" aria-pressed={amount === overCap} onClick={() => { setAmount(overCap); setState({}); }}>Over the cap</button>
        <input id="quick-amount" className="field" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setState({}); }} />
      </div>
      <button className="btn" disabled={!address || !lovelace || state.busy}>{state.busy ? "Confirming on chain…" : "Send payment →"}</button>
      <div aria-live="polite">
        {state.error && <p className="result no">✕ Refused: {state.error.replace(/(\d+) lovelace/, (_, n: string) => `${ada(n)} ADA`).replace(/(\d+) token units/, (_, n: string) => `${ada(n)} ${unit}`)}</p>}
        {state.paid && <p className="result yes">✓ {state.paid} {unit} paid and confirmed.</p>}
      </div>
    </form>
  );
}
