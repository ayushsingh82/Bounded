"use client";

import { BlockfrostProvider, output, TxBuilder } from "@meshsdk/core";
import { useCallback, useEffect, useState } from "react";

import { useExplorer, useVault } from "@/components/app/VaultContext";
import { ada, short } from "@/lib/format";
import type { Sale } from "@/lib/merchant";
import { PRO_DAYS, PRO_PRICE_LOVELACE } from "@/lib/onchain/deployment";
import { FEE } from "@/lib/onchain/vault";

type Report = { approved: boolean; apis: { name: string; priceLovelace: string }[]; count: number; totalLovelace: string; proUntil: number | null; sales: Sale[] };
type Cip30 = { name: string; enable: () => Promise<any> };

const wallets = (): [string, Cip30][] =>
  Object.entries((window as unknown as { cardano?: Record<string, Cip30> }).cardano ?? {}).filter(([, w]) => typeof w?.enable === "function" && w.name);

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What a sale paid: the token if there is one, otherwise ADA. */
const paid = (s: Sale, token?: { unit: string; ticker: string }) => {
  const [unit, quantity] = Object.entries(s.tokens)[0] ?? [];
  if (!unit) return `${ada(s.lovelace)} ADA`;
  return `${ada(quantity)} ${unit === token?.unit ? token.ticker : short(unit, 8, 6)}`;
};

function download(rows: Sale[], token?: { unit: string; ticker: string }) {
  const csv = ["time,amount,transaction", ...rows.map((s) => `${new Date(s.at).toISOString()},"${paid(s, token)}",${s.tx}`)].join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  Object.assign(document.createElement("a"), { href: url, download: "bounded-sales.csv" }).click();
  URL.revokeObjectURL(url);
}

export default function Merchant() {
  const { allowlist, vault } = useVault();
  const explorer = useExplorer();
  const [address, setAddress] = useState("");
  const [report, setReport] = useState<Report>();
  const [status, setStatus] = useState<{ busy?: string; error?: string }>({});
  const [found, setFound] = useState<[string, Cip30][]>([]);

  useEffect(() => {
    const t = setTimeout(() => setFound(wallets()), 600);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    setAddress((a) => a || allowlist[0] || "");
  }, [allowlist]);

  const load = useCallback(async (who: string) => {
    setStatus({ busy: "Reading the chain…" });
    try {
      const res = await fetch(`/api/merchant?address=${encodeURIComponent(who)}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setReport(body);
      setStatus({});
      return body as Report;
    } catch (e) {
      setReport(undefined);
      setStatus({ error: e instanceof Error ? e.message : "could not load" });
    }
  }, []);

  useEffect(() => {
    if (address.startsWith("addr_test1") && address.length > 50) load(address);
  }, [address, load]);

  const subscribe = async (w: Cip30) => {
    setStatus({ busy: "Waiting for your wallet…" });
    try {
      const api = await w.enable();
      if ((await api.getNetworkId()) !== 0) throw new Error("Switch your wallet to the preprod test network.");
      const provider = new BlockfrostProvider("/api/blockfrost");
      const builder = new TxBuilder({ network: "preprod", provider });
      const { changeAddress } = await builder.readPayer(api);
      const built = await builder.build([output({ address: FEE.collector, value: { lovelace: PRO_PRICE_LOVELACE } })], { payer: api });
      await built.sign();
      await built.submit();
      setAddress(changeAddress);
      setStatus({ busy: "Paid. Waiting for the chain, about a minute…" });
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 8000));
        const next = await load(changeAddress);
        if (next?.proUntil) return;
        setStatus({ busy: "Paid. Waiting for the chain, about a minute…" });
      }
      setStatus({ error: "The payment was sent but has not shown up yet. Reload in a few minutes." });
    } catch (e) {
      setStatus({ error: (e instanceof Error ? e.message : JSON.stringify(e)).slice(0, 300) });
    }
  };

  const days = new Map<string, bigint>();
  for (const s of [...(report?.sales ?? [])].reverse()) days.set(day(s.at), (days.get(day(s.at)) ?? 0n) + BigInt(s.lovelace));
  const peak = [...days.values()].reduce((a, b) => (b > a ? b : a), 1n);

  return (
    <>
      <div className="card">
        <h3>Your sales to agents <span className="mute">read from preprod</span></h3>
        <div className="in quick">
          <label htmlFor="merchant">Your payment address</label>
          <div className="choices">
            {allowlist.map((a, i) => <button type="button" key={a} aria-pressed={address === a} onClick={() => setAddress(a)}>Provider {i + 1}</button>)}
          </div>
          <input id="merchant" className="field mono wide" value={address} onChange={(e) => setAddress(e.target.value.trim())} />
          {report && <p className="mute">{report.approved ? "Approved by the vault owner" : "Not on the vault's allowlist"}{report.apis.length > 0 && ` · sells ${report.apis.map((a) => a.name).join(", ")}`}</p>}
          {status.busy && <p className="mute">{status.busy}</p>}
          {status.error && <p className="result no">✕ {status.error}</p>}
        </div>
      </div>

      {report && (
        <>
          <div className="kpis">
            <div className="kpi"><div className="v">{ada(report.totalLovelace)}</div><div className="l">ADA earned from agents</div></div>
            <div className="kpi"><div className="v">{report.count}</div><div className="l">Paid calls</div></div>
            <div className="kpi"><div className="v">{report.count ? ada(BigInt(report.totalLovelace) / BigInt(report.count)) : "0"}</div><div className="l">ADA per call</div></div>
            <div className="kpi"><div className="v">{report.proUntil ? "Pro" : "Free"}</div><div className="l">{report.proUntil ? `until ${day(report.proUntil)}` : "plan"}</div></div>
          </div>

          {report.proUntil ? (
            <div className="card">
              <h3>Revenue by day <button type="button" className="btn sm ghost" onClick={() => download(report.sales, vault?.token)}>Export CSV</button></h3>
              {days.size === 0 ? <div className="empty">No sales yet.</div> : (
                <div className="chart">
                  {[...days].map(([d, v]) => (
                    <div key={d}><b>{ada(v)}</b><i style={{ height: `${Math.max(4, Number((v * 100n) / peak))}px` }} /><span>{d.slice(5)}</span></div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="card">
              <h3>Pro <span className="mute">{ada(PRO_PRICE_LOVELACE)} test ADA for {PRO_DAYS} days</span></h3>
              <div className="in quick">
                <p className="mute">Full sales history, revenue by day and CSV export. Pay from the wallet that receives your sales.</p>
                {found.length === 0 ? <p className="result no">No Cardano wallet found. Install Eternl or Lace and set it to preprod.</p> : (
                  <div className="choices">{found.map(([id, w]) => <button type="button" key={id} disabled={Boolean(status.busy)} onClick={() => subscribe(w)}>Pay with {w.name}</button>)}</div>
                )}
              </div>
            </div>
          )}

          <div className="card">
            <h3>{report.proUntil ? "All sales" : "Latest sales"} {!report.proUntil && report.count > report.sales.length && <span className="mute">{report.count - report.sales.length} more with Pro</span>}</h3>
            {report.sales.length === 0 ? <div className="empty">No agent has paid this address yet.</div> : (
              <div className="tablewrap">
                <table>
                  <thead><tr><th>Amount</th><th>Transaction</th><th>Time</th></tr></thead>
                  <tbody>
                    {report.sales.map((s) => (
                      <tr key={s.tx}>
                        <td>{paid(s, vault?.token)}</td>
                        <td className="mono">{explorer ? <a href={`${explorer}${s.tx}`} target="_blank" rel="noreferrer">{short(s.tx, 10, 8)} ↗</a> : short(s.tx, 10, 8)}</td>
                        <td>{new Date(s.at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
