"use client";

import { BlockfrostProvider, deserializeAddress, ForgeScript, mint, resolveScriptHash, TxBuilder, type BuiltTx } from "@meshsdk/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useExplorer, useVault } from "@/components/app/VaultContext";
import { ada, short, toLovelace } from "@/lib/format";
import { PREPROD_SETTINGS, TEST_TOKEN } from "@/lib/onchain/deployment";
import { DAY_MS, remainingToday, unitOf, VaultContract, type VaultUtxo } from "@/lib/onchain/vault";
import { listWallets, onOwnerChange, rememberedOwner, rememberOwner, type Cip30 } from "@/lib/wallet-owner";

type Session = { contract: VaultContract; owner: string; wallet: string; api: any; provider: BlockfrostProvider; address: string };

const TOKEN_NAME = Array.from(new TextEncoder().encode(TEST_TOKEN), (b) => b.toString(16).padStart(2, "0")).join("");
/** The test token this wallet can mint: a one-signature policy, so the policy differs per wallet. */
const testUnit = (address: string) => resolveScriptHash(ForgeScript.withOneSignature(address)) + TOKEN_NAME;
const label = (unit: string, mine: string) => (!unit ? "ADA" : unit === mine ? TEST_TOKEN : short(unit, 8, 6));

function WalletPicker({ found, active, disabled, pick }: { found: [string, Cip30][]; active?: string; disabled: boolean; pick: (id: string, w: Cip30) => void }) {
  return (
    <div className="wallets" role="group" aria-label="Wallets">
      {found.map(([id, w]) => (
        <button type="button" key={id} aria-pressed={id === active} disabled={disabled} onClick={() => pick(id, w)}>
          {/* The wallet's own icon, as the extension provides it (a data URI). */}
          {w.icon ? <img src={w.icon} alt="" width={28} height={28} /> : <i aria-hidden="true">{w.name.slice(0, 1)}</i>}
          <span>{w.name}<small>{id === active ? "Connected" : "Connect"}</small></span>
        </button>
      ))}
    </div>
  );
}

const keyHash = /^[0-9a-f]{56}$/;
const lines = (text: string) => text.split(/\s+/).filter(Boolean);
const say = (e: unknown) => {
  const text = e instanceof Error ? `${e.message} ${String(e.cause ?? "")}` : typeof e === "object" ? JSON.stringify(e) : String(e);
  // Right after a transaction, the wallet or indexer can still offer a spent coin.
  if (text.includes("BadInputsUTxO")) return "The network is still catching up with your last transaction. Wait a minute and try again.";
  return text.slice(0, 300);
};

export default function MyVault() {
  const { vault: served, allowlist } = useVault();
  const explorer = useExplorer();
  const [found, setFound] = useState<[string, Cip30][]>([]);
  const [session, setSession] = useState<Session>();
  const [vaults, setVaults] = useState<VaultUtxo[]>();
  const [status, setStatus] = useState<{ busy?: string; error?: string; tx?: string }>({});
  const [form, setForm] = useState({ ada: "20", cap: "5", days: "30", agent: "", recipients: "" });
  const [token, setToken] = useState(false);

  // Extensions inject themselves a moment after the page loads.
  useEffect(() => {
    const timers = [600, 2500].map((ms) => setTimeout(() => setFound(listWallets()), ms));
    return () => timers.forEach(clearTimeout);
  }, []);

  useEffect(() => {
    setForm((f) => ({ ...f, agent: f.agent || served?.agentKeyHash || "", recipients: f.recipients || allowlist.join("\n") }));
  }, [served?.agentKeyHash, allowlist]);

  const refresh = useCallback(async (s: Session) => setVaults(await s.contract.findVaults({ owner: s.owner })), []);

  const connect = async (id: string, w: Cip30) => {
    setStatus({ busy: "Waiting for your wallet…" });
    try {
      const api = await w.enable();
      if ((await api.getNetworkId()) !== 0) throw new Error("Switch your wallet to the preprod test network.");
      const provider = new BlockfrostProvider("/api/blockfrost");
      const builder = new TxBuilder({ network: "preprod", provider });
      const { changeAddress } = await builder.readPayer(api);
      const owner = deserializeAddress(changeAddress).pubKeyHash;
      const s = { contract: new VaultContract({ provider, network: "preprod", wallet: api, settings: PREPROD_SETTINGS }), owner, wallet: id, api, provider, address: changeAddress };
      setVaults(undefined);
      setSession(s);
      rememberOwner({ id, owner, name: w.name });
      await refresh(s);
      setStatus({});
    } catch (e) {
      setStatus({ error: say(e) });
    }
  };

  // Follow the sidebar: connect the wallet chosen there, or drop the session on disconnect.
  const connected = useRef("");
  connected.current = session?.wallet ?? "";
  useEffect(() => {
    const follow = () => {
      const chosen = rememberedOwner();
      if (!chosen) { setSession(undefined); return; }
      const w = found.find(([id]) => id === chosen.id);
      if (w && connected.current !== chosen.id) { connected.current = chosen.id; connect(...w); }
    };
    follow();
    return onOwnerChange(follow);
    // connect is recreated on every render; the wallet list is what matters here.
  }, [found]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (label: string, build: (s: Session) => Promise<BuiltTx>, arrived?: (s: Session, txHash: string) => Promise<boolean>) => {
    if (!session) return;
    setStatus({ busy: `${label}: check your wallet to sign…` });
    try {
      const built = await build(session);
      await built.sign();
      await built.submit();
      setStatus({ tx: built.txHash, busy: "Sent. Waiting for the chain, about a minute…" });
      // Poll until the vault list changes; a mint changes none, so it says itself when it has arrived.
      const before = JSON.stringify(vaults?.map((v) => v.utxo.input));
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 6000));
        if (arrived) {
          if (await arrived(session, built.txHash).catch(() => false)) break;
          continue;
        }
        const next = await session.contract.findVaults({ owner: session.owner });
        if (JSON.stringify(next.map((v) => v.utxo.input)) !== before) {
          setVaults(next);
          break;
        }
      }
      setStatus({ tx: built.txHash });
    } catch (e) {
      setStatus({ error: say(e) });
    }
  };

  /** The rules typed in the form, or a message saying what is wrong. */
  const rules = () => {
    const cap = toLovelace(form.cap);
    const days = Number(form.days);
    const recipients = lines(form.recipients);
    if (!cap) throw new Error("Enter a daily cap in ADA.");
    if (!(days >= 1 && days <= 365)) throw new Error("Valid days must be 1 to 365.");
    if (!keyHash.test(form.agent)) throw new Error("The agent key hash must be 56 hex characters.");
    if (recipients.length === 0 || recipients.some((r) => !r.startsWith("addr_test1"))) throw new Error("List preprod addresses, one per line.");
    return { agentKeyHash: form.agent, dailyCap: cap, allowlist: recipients, expiry: Date.now() + days * DAY_MS, unit: token && session ? testUnit(session.address) : "" };
  };

  const attempt = (job: () => Promise<void>) => job().catch((e) => setStatus({ error: say(e) }));

  const create = () =>
    attempt(async () => {
      const r = rules();
      const lovelace = toLovelace(form.ada);
      if (!lovelace || lovelace < (token ? 1n : 2_000_000n)) throw new Error(token ? "Enter how much tUSD to lock." : "Lock at least 2 ADA.");
      if (vaults?.some((v) => v.datum.agent === r.agentKeyHash && unitOf(v.datum) === r.unit)) throw new Error("You already have this kind of vault for this agent. Change or withdraw it instead.");
      if (token) {
        const have = (await walletUtxos(session!)).reduce((n, u) => n + (u.value[r.unit] ?? 0n), 0n);
        if (have < lovelace) throw new Error(`Your wallet shows ${ada(have)} tUSD. If you just minted, give it a minute to sync, then try again.`);
      }
      await send("Create vault", (s) => s.contract.create(r, lovelace));
    });

  const walletUtxos = async (s: Session) => (await new TxBuilder({ network: "preprod", provider: s.provider }).readPayer(s.api)).utxos;

  const mintTest = () =>
    send("Mint 1,000 test tUSD", (s) =>
      new TxBuilder({ network: "preprod", provider: s.provider }).build(
        [mint.native({ script: ForgeScript.withOneSignature(s.address), assets: { [TOKEN_NAME]: 1_000_000_000n } })],
        { payer: s.api },
      ),
      // The wallet syncs after the chain, and the next transaction spends what the wallet reports.
      async (s, txHash) => (await walletUtxos(s)).some((u) => u.txHash === txHash),
    );

  if (!session) {
    return (
      <div className="card">
        <h3>Connect your wallet <span className="mute">preprod only</span></h3>
        <div className="in quick">
          <p className="mute">You sign every change yourself. The app never sees your keys.</p>
          {found.length === 0 ? (
            <p className="result no">No Cardano wallet found. Install Eternl or Lace, set it to preprod, then reload.</p>
          ) : (
            <WalletPicker found={found} disabled={Boolean(status.busy)} pick={connect} />
          )}
          {status.busy && <p className="mute">{status.busy}</p>}
          {status.error && <p className="result no">✕ {status.error}</p>}
        </div>
      </div>
    );
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const busy = Boolean(status.busy);

  return (
    <>
      {status.busy && <div className="banner">{status.busy}</div>}
      {status.error && <p className="result no">✕ {status.error}</p>}
      {status.tx && explorer && <p className="result yes">✓ <a href={`${explorer}${status.tx}`} target="_blank" rel="noreferrer">View transaction {short(status.tx, 8, 8)} ↗</a></p>}

      <div className="card">
        <h3>Wallet <span className="mute">preprod only · pick another to switch</span></h3>
        <div className="in"><WalletPicker found={found} active={session.wallet} disabled={busy} pick={connect} /></div>
      </div>

      <div className="card">
        <h3>Your vaults <span className="mute">owner {short(session.owner, 8, 6)}</span></h3>
        {!vaults ? <div className="empty">Looking on chain…</div> : vaults.length === 0 ? <div className="empty">No vault yet. Create one below.</div> : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Balance</th><th>Cap / day</th><th>Left today</th><th>Fees owed</th><th>Expires</th><th>Agent</th><th /></tr></thead>
              <tbody>
                {vaults.map((v) => (
                  <tr key={`${v.utxo.input.txHash}#${v.utxo.input.outputIndex}`}>
                    <td>{ada(v.amount)} {label(unitOf(v.datum), testUnit(session.address))}</td>
                    <td>{ada(v.datum.dailyCap)}</td>
                    <td>{ada(remainingToday(v.datum, Date.now()))}</td>
                    <td>{ada(v.datum.feesDue)}</td>
                    <td>{new Date(Number(v.datum.expiry)).toLocaleDateString()}</td>
                    <td className="mono">{short(v.datum.agent, 8, 6)}</td>
                    <td className="rowacts">
                      <button className="btn sm ghost" disabled={busy} onClick={() => attempt(async () => { const r = rules(); await send("Change rules", (s) => s.contract.ownerUpdate(v, r)); })}>Apply form rules</button>
                      <button className="btn sm" disabled={busy} onClick={() => send("Withdraw", (s) => s.contract.ownerWithdraw(v))}>Withdraw all</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h3>Vault rules <span className="mute">for a new vault, or to change one</span></h3>
        <div className="in vform">
          <div className="wide choices">
            <button type="button" aria-pressed={!token} onClick={() => setToken(false)}>ADA vault</button>
            <button type="button" aria-pressed={token} onClick={() => setToken(true)}>tUSD vault (test stablecoin)</button>
            {token && <button type="button" disabled={busy} onClick={mintTest}>Mint 1,000 test tUSD</button>}
          </div>
          <label>{token ? "tUSD" : "ADA"} to lock (new vault)<input className="field" value={form.ada} onChange={set("ada")} inputMode="decimal" /></label>
          <label>Daily cap ({token ? "tUSD" : "ADA"})<input className="field" value={form.cap} onChange={set("cap")} inputMode="decimal" /></label>
          <label>Valid for (days)<input className="field" value={form.days} onChange={set("days")} inputMode="numeric" /></label>
          <label className="wide">Agent key hash<input className="field mono" value={form.agent} onChange={set("agent")} /></label>
          <label className="wide">Allowed recipients, one per line<textarea className="field mono" rows={4} value={form.recipients} onChange={set("recipients")} /></label>
          <p className="wide mute">A 1% fee on agent payments is recorded in the vault and paid once it reaches 1 ADA (or 1 tUSD).</p>
          <p className="wide mute">The hosted agent pays only from the app owner&apos;s vault. To use your own vault, run the endpoint with your key hashes.</p>
          <button className="btn wide" disabled={busy} onClick={create}>Create vault →</button>
        </div>
      </div>
    </>
  );
}
