// COPIED from off-chain/src by scripts/sync-onchain.mjs. Do not edit here.
import type { IFetcher, ISubmitter, UTxO } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated";

// Shared, framework-agnostic chain helpers: the bundled CIP-57 blueprint, the
// Settings reference and the provider type. No Node-only dependencies, so it is
// safe in a browser as well as a backend. The blueprint is bundled at build
// time from ../blueprint/plutus.json (see scripts/bundle-blueprint.mjs).

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/** Only the fields this library reads from a CIP-57 blueprint. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/**
 * The Settings instance the vault reads as a reference input (the pause
 * switch): the settings NFT (policy id + hex token name) and the address of the
 * UTxO holding it. See `settingsRefFor` in ./settings.ts.
 */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

// Aiken prefixes validator titles with their module name, e.g. "vault.vault.spend".
// We match on the "<validator>.<purpose>" suffix so the lookup does not depend
// on the module (file) name.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * Where the contracts read the chain and send transactions. Every Mesh provider
 * (BlockfrostProvider, YaciProvider, ...) is both. Give a MeshWallet the same
 * provider object: its UTxO reads are cached for 10 s, and a submit clears it.
 */
export type VaultProvider = IFetcher & ISubmitter;

/** The UTxO holding the settings NFT, or undefined if it isn't on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(settings.address, settings.policyId + settings.tokenName);
  return utxos.find((u) => u.output.plutusData !== undefined);
}
