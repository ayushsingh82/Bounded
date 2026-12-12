"use client";

import { useEffect, useState } from "react";

import { useExplorer, useVault } from "@/components/app/VaultContext";
import { ada, short } from "@/lib/format";
import { spendFetch } from "@/lib/spend-fetch";

type Item = { id: string; name: string; category: string; about: string; priceLovelace: string; address: string; approved: boolean };
type Result = { busy?: boolean; error?: string; data?: unknown; tx?: string };

function Card({ item }: { item: Item }) {
  const { vault, record } = useVault();
  const explorer = useExplorer();
  const [r, setR] = useState<Result>({});

  const buy = async () => {
    setR({ busy: true });
    try {
      const res = await spendFetch(`/api/market/${item.id}`, { method: "POST" });
      const body = await res.json();
      if (body.payment) record({ tx: body.payment.txHash, to: item.address, lovelace: item.priceLovelace, at: Date.now() });
      setR({ error: body.error, data: body.data ?? undefined, tx: body.payment?.txHash });
    } catch {
      setR({ error: "no response from the server" });
    }
  };

  return (
    <article className="card api">
      <div className="apihead">
        <span className="badge">{item.category}</span>
        <span className={`badge ${item.approved ? "ok" : "bad"}`}>{item.approved ? "Approved" : "Not approved"}</span>
      </div>
      <h3>{item.name}</h3>
      <p>{item.about}</p>
      <dl>
        <div><dt>Price per call</dt><dd>{ada(item.priceLovelace)} ADA</dd></div>
        <div><dt>Paid to</dt><dd className="mono">{short(item.address, 12, 6)}</dd></div>
        <div><dt>Endpoint</dt><dd className="mono">/api/market/{item.id}</dd></div>
      </dl>
      <button className="btn" onClick={buy} disabled={r.busy || !vault?.found}>
        {r.busy ? "Paying on chain…" : `Buy one call · ${ada(item.priceLovelace)} ADA`}
      </button>
      {r.error && <p className="result no">✕ {r.error}</p>}
      {r.tx && (
        <p className="result yes">
          ✓ Paid {explorer ? <a href={`${explorer}${r.tx}`} target="_blank" rel="noreferrer">{short(r.tx, 8, 8)} ↗</a> : short(r.tx, 8, 8)}
        </p>
      )}
      {r.data !== undefined && <pre>{JSON.stringify(r.data, null, 2)}</pre>}
    </article>
  );
}

export default function Market() {
  const [items, setItems] = useState<Item[]>();
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState("");

  useEffect(() => {
    fetch("/api/market", { cache: "no-store" })
      .then((r) => r.json())
      .then((b) => setItems(b.listings))
      .catch(() => setItems([]));
  }, []);

  if (!items) return <div className="card empty">Loading the marketplace…</div>;
  const categories = ["All", ...new Set(items.map((i) => i.category))];
  const shown = items.filter((i) => (category === "All" || i.category === category) && `${i.name} ${i.about}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <div className="marketbar">
        <p>APIs your agent can buy, one call at a time. It can only pay providers the vault owner approved.</p>
        <div className="choices">
          {categories.map((c) => <button type="button" key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>{c}</button>)}
          <input className="field search" placeholder="Search APIs" aria-label="Search APIs" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <div className="apis">
        {shown.map((i) => <Card key={i.id} item={i} />)}
      </div>
      {shown.length === 0 && <div className="card empty">No API matches.</div>}
    </>
  );
}
