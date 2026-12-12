// The one thing vault.ts needs from off-chain/src/settings.ts.
import type { IFetcher } from "@meshsdk/core";

export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}
