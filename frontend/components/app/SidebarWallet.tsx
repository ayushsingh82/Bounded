"use client";

import { BlockfrostProvider, deserializeAddress, TxBuilder } from "@meshsdk/core";
import Link from "next/link";
import { useEffect, useState } from "react";

import { useMyVaults } from "@/components/app/useMyVaults";
import { useWalletBalance } from "@/components/app/useWalletBalance";
import { Icon } from "@/components/Icon";
import { ada, short } from "@/lib/format";
import { TEST_TOKEN } from "@/lib/onchain/deployment";
import { remainingToday, unitOf } from "@/lib/onchain/vault";
import { listWallets, rememberOwner, type Cip30 } from "@/lib/wallet-owner";

export default function SidebarWallet() {
  const { me, vaults, error: readError } = useMyVaults();
  const balances = useWalletBalance(me);
  const [found, setFound] = useState<[string, Cip30][]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Extensions inject themselves a moment after the page loads.
  useEffect(() => {
    const timers = [600, 2500].map((ms) => setTimeout(() => setFound(listWallets()), ms));
    return () => timers.forEach(clearTimeout);
  }, []);

  const connect = async (id: string, w: Cip30) => {
    setBusy(true);
    setError("");
    try {
      const api = await w.enable();
      if ((await api.getNetworkId()) !== 0) throw new Error("Switch your wallet to preprod.");
      const { changeAddress } = await new TxBuilder({ network: "preprod", provider: new BlockfrostProvider("/api/blockfrost") }).readPayer(api);
      rememberOwner({ id, name: w.name, owner: deserializeAddress(changeAddress).pubKeyHash! });
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message.slice(0, 120) : "The wallet did not connect.");
    }
    setBusy(false);
  };

  const icon = (w?: Cip30) => (w?.icon ? <img src={w.icon} alt="" width={20} height={20} /> : <Icon name="key" />);
  const adaVaults = vaults?.filter((v) => !unitOf(v.datum)) ?? [];
  const tokenVaults = (vaults?.length ?? 0) - adaVaults.length;
  const balance = adaVaults.reduce((s, v) => s + v.amount, 0n);
  const left = adaVaults.reduce((s, v) => s + remainingToday(v.datum, Date.now()), 0n);

  return (
    <div className="sidewallet">
      {me ? (
        <>
          <p className="who">{icon(found.find(([id]) => id === me.id)?.[1])}<span>{me.name}<small>{short(me.owner, 6, 4)}</small></span></p>
          <dl>
            <dt>In your wallet</dt>
            <dd>{balances ? `${ada(balances.lovelace)} ADA` : "…"}</dd>
            <dd>{balances ? `${ada(balances.token)} ${TEST_TOKEN}` : "…"}</dd>
          </dl>
          {readError ? <p className="hint">{readError}</p> : !vaults ? <p className="hint">Looking on chain…</p> : vaults.length === 0 ? (
            <p className="hint">No vault yet.</p>
          ) : (
            <dl>
              <dt>Left today</dt><dd className="big">{ada(left)} <small>ADA</small></dd>
              <dt>In your vault</dt><dd>{ada(balance)} ADA{tokenVaults > 0 && ` + ${tokenVaults} token vault`}</dd>
            </dl>
          )}
          <Link className="act solid" href="/dashboard/vault">{vaults?.length === 0 ? "Create vault" : "Manage vault"}</Link>
          <button type="button" className="act" onClick={() => rememberOwner(null)}>Disconnect</button>
        </>
      ) : (
        <>
          <button type="button" className="act solid" aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)}>{busy ? "Check your wallet…" : "Connect wallet"}</button>
          {open && (found.length === 0
            ? <p className="hint">No Cardano wallet found. Install Lace or Eternl, set it to preprod, then reload.</p>
            : found.map(([id, w]) => <button type="button" key={id} className="act pick" disabled={busy} onClick={() => connect(id, w)}>{icon(w)}{w.name}</button>))}
        </>
      )}
      {error && <p className="hint bad">{error}</p>}
    </div>
  );
}
