"use client";

import { useEffect, useState } from "react";

import { Icon } from "@/components/Icon";

const CAP = 10;
const RECIPIENTS = ["Data API", "Compute", "Stranger"];
const AMOUNTS = [2, 4, 9];
const CHECKS = [
  ["users", "Allowlist"],
  ["gauge", "Daily cap"],
  ["clock", "Expiry"],
  ["pause", "Kill switch"],
];
const REASONS = ["not on the allowlist", "over today's cap", "the vault has expired", "payments are paused"];

/** A check in progress: `step` rules looked at so far, `fails` the rule that refuses (-1: none). */
type Run = { step: number; fails: number; amount: number; to: string };

/** A toy vault the visitor can try to get past. Runs in the browser and sends nothing. */
export function PaymentDemo() {
  const [to, setTo] = useState(RECIPIENTS[0]!);
  const [amount, setAmount] = useState(AMOUNTS[1]!);
  const [paused, setPaused] = useState(false);
  const [spent, setSpent] = useState(0);
  const [run, setRun] = useState<Run | null>(null);

  const end = run ? (run.fails < 0 ? CHECKS.length : run.fails + 1) : 0;
  const busy = run !== null && run.step < end;
  const done = run !== null && run.step >= end;
  const refused = done && run.fails >= 0;

  // Look at one rule at a time; money only moves after the last one passes.
  useEffect(() => {
    if (!run || run.step >= end) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(() => {
      const step = still ? end : run.step + 1;
      setRun({ ...run, step });
      if (step >= end && run.fails < 0) setSpent((s) => s + run.amount);
    }, still ? 0 : 320);
    return () => clearTimeout(timer);
  }, [run, end]);

  const pay = () => {
    const fails = to === "Stranger" ? 0 : spent + amount > CAP ? 1 : paused ? 3 : -1;
    setRun({ step: 0, fails, amount, to });
  };

  const verdict = !run
    ? "Pick a payment and press Pay. Try to get past the vault."
    : !done
      ? "Checking on chain…"
      : run.fails < 0
        ? `Paid ${run.amount} ADA to ${run.to}.`
        : `Refused: ${REASONS[run.fails]}.`;

  return (
    <div className="demo">
      <div className="demohead">
        <span className="tag">Try it · simulation</span>
        <button type="button" className="reset" onClick={() => { setSpent(0); setRun(null); setPaused(false); }}>Reset</button>
      </div>
      <div className="controls">
        <fieldset disabled={busy}>
          <legend>Pay to</legend>
          {RECIPIENTS.map((r) => <button type="button" key={r} aria-pressed={to === r} onClick={() => { setTo(r); setRun(null); }}>{r}</button>)}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>Amount</legend>
          {AMOUNTS.map((a) => <button type="button" key={a} aria-pressed={amount === a} onClick={() => { setAmount(a); setRun(null); }}>{a} ADA</button>)}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>Owner</legend>
          <button type="button" className="kill" aria-pressed={paused} onClick={() => { setPaused(!paused); setRun(null); }}>{paused ? "Paused" : "Kill switch"}</button>
        </fieldset>
        <button type="button" className="go" onClick={pay} disabled={busy}>Pay →</button>
      </div>
      <ul>
        {CHECKS.map(([icon, name], i) => {
          const state = !run || run.step <= i || i >= end ? "" : i === run.fails ? "no" : "yes";
          return (
            <li key={name} className={state}>
              <Icon name={icon!} />
              {name}
              <b>{state === "yes" ? "✓" : state === "no" ? "✕" : ""}</b>
            </li>
          );
        })}
      </ul>
      <div className="bar"><div style={{ width: `${(spent / CAP) * 100}%` }} /></div>
      <div className="foot">
        <p className={done ? (refused ? "verdict no" : "verdict yes") : "verdict"} aria-live="polite">{verdict}</p>
        <span>{spent} / {CAP} ADA today</span>
      </div>
    </div>
  );
}
