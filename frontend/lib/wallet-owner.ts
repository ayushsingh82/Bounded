// The wallet the visitor connected, shared by the sidebar, My vault and Overview.
// Only public data is stored: the owner's key hash is on chain anyway.
const STORE = "bounded:wallet";
const CHANGED = "bounded:wallet";

export type Owner = { id: string; owner: string; name: string };
export type Cip30 = { name: string; icon?: string; enable: () => Promise<any> };

/** Installed CIP-30 wallets. Some extensions register twice, so one entry per name. */
export function listWallets(): [string, Cip30][] {
  const all = Object.entries((window as unknown as { cardano?: Record<string, Cip30> }).cardano ?? {}).filter(([, w]) => typeof w?.enable === "function" && w.name);
  return all.filter(([, w], i) => all.findIndex(([, x]) => x.name === w.name) === i);
}

export function rememberOwner(o: Owner | null) {
  const next = o ? JSON.stringify(o) : null;
  if (localStorage.getItem(STORE) === next) return;
  if (next) localStorage.setItem(STORE, next);
  else localStorage.removeItem(STORE);
  window.dispatchEvent(new Event(CHANGED));
}

export function rememberedOwner(): Owner | null {
  try {
    const o = JSON.parse(localStorage.getItem(STORE) ?? "null") as Owner | null;
    return o && o.id && /^[0-9a-f]{56}$/.test(o.owner) ? o : null;
  } catch {
    return null;
  }
}

/** Calls `run` when the connected wallet changes. Returns the way to stop listening. */
export function onOwnerChange(run: (o: Owner | null) => void) {
  const listen = () => run(rememberedOwner());
  window.addEventListener(CHANGED, listen);
  return () => window.removeEventListener(CHANGED, listen);
}
