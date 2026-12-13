import { BlockfrostProvider } from "@meshsdk/core";
import { useEffect, useState } from "react";

import { PREPROD_SETTINGS } from "@/lib/onchain/deployment";
import { VaultContract, type VaultUtxo } from "@/lib/onchain/vault";
import { onOwnerChange, rememberedOwner, type Owner } from "@/lib/wallet-owner";

/** The connected wallet and its vaults, read from the chain without asking the wallet. */
export function useMyVaults() {
  const [me, setMe] = useState<Owner | null>(null);
  const [vaults, setVaults] = useState<VaultUtxo[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    setMe(rememberedOwner());
    return onOwnerChange(setMe);
  }, []);

  useEffect(() => {
    setVaults(undefined);
    if (!me) return;
    let current = true;
    const load = async () => {
      try {
        const provider = new BlockfrostProvider("/api/blockfrost");
        // Only findVaults is used, which never touches the wallet.
        const contract = new VaultContract({ provider, network: "preprod", wallet: undefined as never, settings: PREPROD_SETTINGS });
        const found = await contract.findVaults({ owner: me.owner });
        if (current) { setVaults(found); setError(""); }
      } catch {
        if (current) setError("Could not read the chain.");
      }
    };
    load();
    const t = setInterval(load, 20_000);
    return () => { current = false; clearInterval(t); };
  }, [me]);

  return { me, vaults, error };
}
