"use client";

import { useState } from "react";

import { CopyButton } from "@/components/app/Bits";
import { useVault } from "@/components/app/VaultContext";
import { toLovelace } from "@/lib/format";

function Row({ n, address }: { n: number; address: string }) {
  const { payNow, vault } = useVault();
  const [amount, setAmount] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string; ok?: boolean }>({});
  const lovelace = toLovelace(amount);

  return (
    <tr>
      <td>{n}</td>
      <td className="mono" style={{ wordBreak: "break-all" }}>{address} <CopyButton text={address} /></td>
      <td>
        <form
          className="payform"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!lovelace) return;
            setState({ busy: true });
            const error = await payNow(address, lovelace.toString());
            setState(error ? { error } : { ok: true });
            if (!error) setAmount("");
          }}
        >
          <input className="field" inputMode="decimal" placeholder="ADA" aria-label={`Amount for recipient ${n}`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <button className="btn sm" disabled={!lovelace || state.busy || !vault?.found}>{state.busy ? "Confirming…" : "Pay"}</button>
        </form>
        {state.error && <div className="err">Refused: {state.error}</div>}
        {state.ok && <div className="okt">Confirmed on chain.</div>}
      </td>
    </tr>
  );
}

export default function Recipients() {
  const { allowlist } = useVault();
  return (
    <div className="card">
      <h3>Allowed recipients <span className="mute">set by the vault owner</span></h3>
      {allowlist.length === 0 ? (
        <div className="empty">No recipients to show.</div>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>#</th><th>Address</th><th style={{ textAlign: "right" }}>Send</th></tr></thead>
            <tbody>{allowlist.map((a, i) => <Row key={a} n={i + 1} address={a} />)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
