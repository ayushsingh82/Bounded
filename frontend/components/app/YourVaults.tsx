"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useMyVaults } from "@/components/app/useMyVaults";
import { useVault } from "@/components/app/VaultContext";
import { ada, short } from "@/lib/format";
import { TEST_TOKEN } from "@/lib/onchain/deployment";
import { remainingToday, unitOf, type VaultUtxo } from "@/lib/onchain/vault";
import { rememberOwner } from "@/lib/wallet-owner";

const TOKEN_HEX = Array.from(new TextEncoder().encode(TEST_TOKEN), (b) => b.toString(16).padStart(2, "0")).join("");
const asset = (v: VaultUtxo) => (!unitOf(v.datum) ? "ADA" : unitOf(v.datum).endsWith(TOKEN_HEX) ? TEST_TOKEN : "token");
// Stays the same when a vault is spent from or changed (its UTxO does not).
const idOf = (v: VaultUtxo) => `${v.datum.agent}:${unitOf(v.datum)}`;
const NEW_FOR_MS = 10 * 60_000;

/** Ids of vaults that appeared in this browser in the last few minutes. */
function useNewVaults(owner: string | undefined, vaults: VaultUtxo[] | undefined) {
  const [fresh, setFresh] = useState<string[]>([]);
  useEffect(() => {
    if (!owner || !vaults) return;
    const key = `bounded:seen:${owner}`;
    const stored = localStorage.getItem(key);
    const seen = JSON.parse(stored ?? "{}") as Record<string, number>;
    const now = Date.now();
    // On the first look nothing counts as new.
    const next = Object.fromEntries(vaults.map((v) => [idOf(v), seen[idOf(v)] ?? (stored === null ? 0 : now)]));
    localStorage.setItem(key, JSON.stringify(next));
    setFresh(Object.keys(next).filter((id) => now - next[id]! < NEW_FOR_MS));
  }, [owner, vaults]);
  return fresh;
}

/** The visitor's own vaults, read from the chain. No wallet prompt: reading needs only the key hash. */
export default function YourVaults() {
  const { vault: served } = useVault();
  const { me, vaults, error } = useMyVaults();
  const fresh = useNewVaults(me?.owner, vaults);

  if (!me) {
    return (
      <section className="mine">
        <header><h3>Your vaults</h3></header>
        <p className="none"><Link href="/dashboard/vault">Connect your wallet</Link> to see your own vaults here.</p>
      </section>
    );
  }

  return (
    <section className="mine">
      <header>
        <h3>Your vaults{vaults && <em>{vaults.length}</em>}</h3>
        <span>{me.name} · {short(me.owner, 8, 6)}</span>
        <button type="button" onClick={() => rememberOwner(null)}>Disconnect</button>
      </header>
      {error && <p className="none">✕ {error}</p>}
      {!vaults ? <p className="none">Looking on chain…</p> : vaults.length === 0 ? (
        <p className="none">This wallet has no vault yet. <Link href="/dashboard/vault">Create one →</Link></p>
      ) : (
        <div className="tiles">
          {vaults.map((v) => {
            const left = remainingToday(v.datum, Date.now());
            const cap = v.datum.dailyCap;
            const isNew = fresh.includes(idOf(v));
            return (
              <article key={idOf(v)} className={`${unitOf(v.datum) ? "token" : ""} ${isNew ? "new" : ""}`}>
                <p className="kind">{asset(v)} vault{isNew && <b>New</b>}</p>
                <p className="left">{ada(left)} <small>{asset(v)} left today</small></p>
                <div className="bar"><i style={{ width: `${cap > 0n ? Number((left * 100n) / cap) : 0}%` }} /></div>
                <dl>
                  <div><dt>In the vault</dt><dd>{ada(v.amount)} {asset(v)}</dd></div>
                  <div><dt>Daily cap</dt><dd>{ada(cap)}</dd></div>
                  <div><dt>Fees owed</dt><dd>{ada(v.datum.feesDue)}</dd></div>
                  <div><dt>Expires</dt><dd>{new Date(Number(v.datum.expiry)).toLocaleDateString()}</dd></div>
                  <div><dt>Agent</dt><dd>{v.datum.agent === served?.agentKeyHash ? "This app's agent" : short(v.datum.agent, 6, 4)}</dd></div>
                </dl>
              </article>
            );
          })}
        </div>
      )}
      <footer>Change or withdraw on <Link href="/dashboard/vault">My vault</Link>. Everything below is the app&apos;s demo vault.</footer>
    </section>
  );
}
