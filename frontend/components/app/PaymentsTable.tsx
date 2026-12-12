"use client";

import Link from "next/link";

import { useExplorer, type Payment } from "@/components/app/VaultContext";
import { ada, short } from "@/lib/format";

export function PaymentsTable({ rows }: { rows: Payment[] }) {
  const explorer = useExplorer();
  if (rows.length === 0) {
    return (
      <div className="empty">
        <p>No payments made from this browser yet.</p>
        <p style={{ marginTop: 14 }}><Link className="btn sm" href="/dashboard/agent">Ask the agent to pay</Link></p>
      </div>
    );
  }
  return (
    <div className="tablewrap">
      <table>
        <thead><tr><th>Amount</th><th>Recipient</th><th>Transaction</th><th>Time</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.tx}>
              <td>{ada(p.lovelace)} {p.ticker ?? "ADA"}</td>
              <td className="mono">{short(p.to, 16, 8)}</td>
              <td className="mono">
                {explorer ? <a href={`${explorer}${p.tx}`} target="_blank" rel="noreferrer">{short(p.tx, 10, 8)} ↗</a> : short(p.tx, 10, 8)}
              </td>
              <td>{new Date(p.at).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
