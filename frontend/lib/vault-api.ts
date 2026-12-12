// Server-side client for the Bounded endpoint. Never imported by client code,
// so VAULT_API_KEY stays on the server.

const base = () => (process.env.VAULT_API_URL ?? "http://localhost:8787").replace(/\/$/, "");

export type VaultState = {
  vaultAddress: string;
  agentKeyHash: string;
  network: string;
  found: boolean;
  lovelace?: string;
  dailyCapLovelace?: string;
  spentTodayLovelace?: string;
  remainingTodayLovelace?: string;
  expiry?: number;
  expired?: boolean;
  paused?: boolean;
  allowlistMatchesChain?: boolean;
  feesDueLovelace?: string;
  feeBps?: number;
  token?: { unit: string; ticker: string; balance: string; dailyCap: string; spentToday: string; remainingToday: string; feesDue: string };
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

async function call<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${base()}${path}`, { ...init, cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, status: res.status, error: String(body.error ?? res.statusText) };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, error: `cannot reach the Bounded endpoint at ${base()}` };
  }
}

export const getVault = () => call<VaultState>("/vault");
export const getAllowlist = () => call<{ recipients: string[] }>("/allowlist");
export const pay = (recipient: string, lovelace: string, asset?: "token") =>
  call<{ txHash: string; paidLovelace: string; recipient: string; remainingTodayLovelace: string }>("/pay", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.VAULT_API_KEY ?? ""}`,
    },
    body: JSON.stringify({ recipient, lovelace, asset }),
  });
