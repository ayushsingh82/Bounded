import { BlockfrostProvider, ForgeScript, resolveScriptHash, TxBuilder } from "@meshsdk/core";
import { useEffect, useState } from "react";

import { TEST_TOKEN } from "@/lib/onchain/deployment";
import { listWallets, type Owner } from "@/lib/wallet-owner";

export const TOKEN_NAME = Array.from(new TextEncoder().encode(TEST_TOKEN), (b) => b.toString(16).padStart(2, "0")).join("");

/** The test token this wallet mints: its own policy, so its unit depends on the address. */
export const testUnit = (address: string) => resolveScriptHash(ForgeScript.withOneSignature(address)) + TOKEN_NAME;

/** What the connected wallet itself reports holding. `enable` is silent once the site is allowed. */
export function useWalletBalance(me: Owner | null) {
  const [balance, setBalance] = useState<{ lovelace: bigint; token: bigint }>();

  useEffect(() => {
    setBalance(undefined);
    if (!me) return;
    let current = true;
    let api: unknown;
    const load = async () => {
      try {
        const wallet = listWallets().find(([id]) => id === me.id)?.[1];
        if (!wallet) return;
        api ??= await wallet.enable();
        const builder = new TxBuilder({ network: "preprod", provider: new BlockfrostProvider("/api/blockfrost") });
        const { utxos, changeAddress } = await builder.readPayer(api as never);
        const unit = testUnit(changeAddress);
        const sum = (u: string) => utxos.reduce((n, x) => n + (x.value[u] ?? 0n), 0n);
        if (current) setBalance({ lovelace: sum("lovelace"), token: sum(unit) });
      } catch {
        // Keep the last figures; the next try may work.
      }
    };
    // Extensions inject themselves a moment after the page loads.
    const first = setTimeout(load, 700);
    const t = setInterval(load, 15_000);
    return () => { current = false; clearTimeout(first); clearInterval(t); };
  }, [me]);

  return balance;
}
