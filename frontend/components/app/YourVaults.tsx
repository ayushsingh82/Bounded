"use client";

import Link from "next/link";

import { useMyVaults } from "@/components/app/useMyVaults";
import { useVault } from "@/components/app/VaultContext";
import { ada, short } from "@/lib/format";
import { remainingToday, unitOf } from "@/lib/onchain/vault";
import { rememberOwner } from "@/lib/wallet-owner";

/** The visitor's own vaults, read from the chain. No wallet prompt: reading needs only the key hash. */
export default function YourVaults() {
  const { vault: served } = useVault();
  const { me, vaults, error } = useMyVaults();

  if (!me) {
    return (
      <div className="card">
        <h3>Your vault <span className="mute">from your wallet</span></h3>
        <div className="in"><p className="mute"><Link href="/dashboard/vault">Connect your wallet on My vault</Link> to see your own vault here.</p></div>
      </div>
    );
  }

  return (
    <div className="card">
      <h3>
        Your vault <span className="mute">{me.name} · {short(me.owner, 8, 6)}{" "}
          <button type="button" className="btn sm ghost" onClick={() => rememberOwner(null)}>Disconnect</button>
        </span>
      </h3>
      {error && <p className="result no">✕ {error}</p>}
      {!vaults ? <div className="empty">Looking on chain…</div> : vaults.length === 0 ? (
        <div className="empty">This wallet has no vault yet. <Link href="/dashboard/vault">Create one</Link>.</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Balance</th><th>Cap / day</th><th>Left today</th><th>Fees owed</th><th>Expires</th><th>Agent</th></tr></thead>
            <tbody>
              {vaults.map((v) => (
                <tr key={`${v.utxo.input.txHash}#${v.utxo.input.outputIndex}`}>
                  <td>{ada(v.amount)} {unitOf(v.datum) ? "tokens" : "ADA"}</td>
                  <td>{ada(v.datum.dailyCap)}</td>
                  <td>{ada(remainingToday(v.datum, Date.now()))}</td>
                  <td>{ada(v.datum.feesDue)}</td>
                  <td>{new Date(Number(v.datum.expiry)).toLocaleDateString()}</td>
                  <td>{v.datum.agent === served?.agentKeyHash ? "This app's agent" : short(v.datum.agent, 8, 6)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="in"><p className="mute">Change or withdraw it on <Link href="/dashboard/vault">My vault</Link>. The sections below show the app&apos;s demo vault, which the hosted agent pays from.</p></div>
    </div>
  );
}
