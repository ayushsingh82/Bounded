"use client";

import dynamic from "next/dynamic";
import Link from "next/link";

import { CopyButton, ResetIn } from "@/components/app/Bits";
import { PaymentsTable } from "@/components/app/PaymentsTable";
import { QuickPay } from "@/components/app/QuickPay";
import { useVault } from "@/components/app/VaultContext";
import { Icon } from "@/components/Icon";
import { ada } from "@/lib/format";

const SEGMENTS = 20;

// Reads the chain with Mesh, so only in the browser.
const YourVaults = dynamic(() => import("@/components/app/YourVaults"), { ssr: false });

export default function Overview() {
  return (
    <>
      <YourVaults />
      <AppVault />
    </>
  );
}

function AppVault() {
  const { vault: v, allowlist, payments } = useVault();
  if (!v) return <div className="card empty">Loading the vault…</div>;
  if (!v.found) return <div className="card empty">No vault found for this agent. Create one with the owner CLI.</div>;

  const cap = BigInt(v.dailyCapLovelace ?? "0");
  const spent = BigInt(v.spentTodayLovelace ?? "0");
  const used = cap > 0n ? Number((spent * 100n) / cap) : 0;
  const days = v.expiry ? Math.max(0, Math.ceil((v.expiry - Date.now()) / 86_400_000)) : 0;

  const rules = [
    ["users", "Allowlist", v.allowlistMatchesChain, v.allowlistMatchesChain ? "Matches the chain" : "Does not match"],
    ["gauge", "Daily cap", used < 100, used < 100 ? `${ada(v.remainingTodayLovelace)} ADA left` : "Used up today"],
    ["clock", "Expiry", !v.expired, v.expired ? "Expired" : `${days} ${days === 1 ? "day" : "days"} left`],
    ["pause", "Kill switch", !v.paused, v.paused ? "On: frozen" : "Off"],
  ] as const;

  return (
    <>
      <div className="allowance card">
        <div>
          <p className="mute">Left to spend today</p>
          <p className="amount">{ada(v.remainingTodayLovelace)} <small>ADA</small></p>
        </div>
        <div className="grow">
          <div className="segments" role="progressbar" aria-label="Daily cap used" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}>
            {Array.from({ length: SEGMENTS }, (_, i) => <i key={i} className={(i * 100) / SEGMENTS < used ? "used" : ""} style={{ animationDelay: `${i * 30}ms` }} />)}
          </div>
          <p className="legend">
            <span>{ada(v.spentTodayLovelace)} of {ada(v.dailyCapLovelace)} ADA spent</span>
            <span>Resets in <ResetIn /></span>
            {v.feeBps !== undefined && <span>{v.feeBps / 100}% fee · {ada(v.feesDueLovelace)} ADA owed</span>}
          </p>
        </div>
      </div>

      {v.token && (
        <div className="allowance card">
          <div>
            <p className="mute">Left today in {v.token.ticker} <span className="badge">test token</span></p>
            <p className="amount">{ada(v.token.remainingToday)} <small>{v.token.ticker}</small></p>
          </div>
          <div className="grow">
            <p className="legend">
              <span>{ada(v.token.spentToday)} of {ada(v.token.dailyCap)} spent today</span>
              <span>{ada(v.token.balance)} {v.token.ticker} in the vault</span>
              <span>{ada(v.token.feesDue)} {v.token.ticker} fee owed</span>
            </p>
          </div>
        </div>
      )}

      <div className="kpis">
        <div className="kpi"><Icon name="lock" /><div className="v">{ada(v.lovelace)}</div><div className="l">ADA in the vault</div></div>
        <div className="kpi"><Icon name="gauge" /><div className="v">{ada(v.dailyCapLovelace)}</div><div className="l">ADA daily cap</div></div>
        <Link className="kpi" href="/dashboard/recipients"><Icon name="users" /><div className="v">{allowlist.length}</div><div className="l">Allowed recipients →</div></Link>
        <Link className="kpi" href="/dashboard/payments"><Icon name="list" /><div className="v">{payments.length}</div><div className="l">Payments from this browser →</div></Link>
      </div>

      <div className="grid2">
        <div className="card">
          <h3>Quick pay <span className="mute">the vault decides</span></h3>
          <div className="in"><QuickPay /></div>
        </div>
        <div className="card">
          <h3>Rules right now</h3>
          <ul className="checks">
            {rules.map(([icon, name, ok, note]) => (
              <li key={name} className={ok ? "" : "bad"}>
                <Icon name={icon} />
                <span>{name}</span>
                <em>{note}</em>
                <b>{ok ? "✓" : "✕"}</b>
              </li>
            ))}
          </ul>
          <div className="address">
            <p className="mute">Vault address <CopyButton text={v.vaultAddress} /></p>
            <p className="mono">{v.vaultAddress}</p>
          </div>
        </div>
      </div>

      <div className="card">
        <h3>Recent payments <Link href="/dashboard/payments" className="mute">View all</Link></h3>
        <PaymentsTable rows={payments.slice(0, 5)} />
      </div>
    </>
  );
}
