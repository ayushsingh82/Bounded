import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, type BuiltTx, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./chain.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { launchSettings, ProtocolSettings } from "./settings.js";
import { DAY_MS, remainingToday, VaultContract } from "./vault.js";

// End-to-end test of the agent spending vault on a real local devnet
// (Yaci DevKit). Every rule is exercised against the real validator:
// the allowed payment, the allowlist, the daily cap, the pause kill switch,
// the owner's rule update (agent revocation) and the owner's withdrawal.
// Skips unless a devnet is up (INDEXER_URL) and the blueprint is built.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function submit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

(canRun ? describe : describe.skip)("agent vault on a Yaci devnet", () => {
  it("enforces cap, allowlist, pause and revocation on chain", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    const newWallet = async () => {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      return { wallet, words, address: await wallet.getChangeAddress() };
    };
    const fund = async (address: string) => {
      await provider.addressTopup(address, "10"); // collateral
      await provider.addressTopup(address, "10000");
      await provider.addressTopup(address, "10000");
      await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 3);
    };

    const owner = await newWallet();
    const agent = await newWallet();
    const alice = (await newWallet()).address;
    const bob = (await newWallet()).address;
    const mallory = (await newWallet()).address;
    await fund(owner.address);
    await fund(agent.address);
    const keyHash = (a: string) => deserializeAddress(a).pubKeyHash;
    const agentKh = keyHash(agent.address);

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: owner.words,
      },
      provider,
    );

    // Settings instance (the pause kill switch), owned by the owner.
    const launch = await launchSettings({ provider, wallet: owner.wallet, network, applyDelay: 0 });
    await waitForTx(provider, await submit(launch.built));
    const settings = new ProtocolSettings({
      provider,
      wallet: owner.wallet,
      network,
      deployment: launch.deployment,
    });
    const setPaused = async (paused: boolean) => {
      const proposal = await settings.proposePaused(paused);
      await waitForTx(provider, await submit(proposal.built));
      await waitUntil(provider, proposal.applyAfter);
      await waitForTx(provider, await submit(await settings.apply()));
      expect((await settings.read()).paused).toBe(paused);
    };

    const ownerVault = new VaultContract({ provider, network, wallet: owner.wallet, settings: settings.ref });
    const agentVault = new VaultContract({ provider, network, wallet: agent.wallet, settings: settings.ref });
    const allowlist = [alice, bob];
    const expiry = Date.now() + 7 * DAY_MS;

    // 1. The owner creates a 50 ADA vault: 10 ADA per day, paying alice or bob.
    const create = await ownerVault.create(
      { agentKeyHash: agentKh!, dailyCap: 10n * ADA, allowlist, expiry },
      50n * ADA,
    );
    await waitForTx(provider, await submit(create));
    const current = async () => {
      const found = await agentVault.findVaults({ owner: keyHash(owner.address), agent: agentKh });
      expect(found).toHaveLength(1);
      return found[0]!;
    };
    let vault = await current();
    expect(vault.lovelace).toBe(50n * ADA);
    expect(vault.datum.spent).toBe(0n);

    // 2. The agent pays alice 4 ADA: allowed.
    const first = await agentVault.agentSpend(vault, allowlist, alice, 4n * ADA);
    await waitForTx(provider, await submit(first.built));
    vault = await current();
    expect(vault.lovelace).toBe(46n * ADA);
    expect(vault.datum.spent).toBe(4n * ADA);
    expect(remainingToday(vault.datum, Date.now())).toBe(6n * ADA);

    // 3. Mallory is not on the allowlist. The agent lies about the allowlist
    //    (so the off-chain check passes); the validator still rejects it.
    await expect(
      agentVault.agentSpend(vault, [alice, bob, mallory], mallory, 1n * ADA),
    ).rejects.toThrow();

    // 4. Over the daily cap. 4 + 7 > 10. The agent lies about how much it has
    //    already spent; the validator checks the real datum and rejects it.
    await expect(
      agentVault.agentSpend({ ...vault, datum: { ...vault.datum, spent: 0n } }, allowlist, bob, 7n * ADA),
    ).rejects.toThrow();
    // The honest off-chain check gives a clear reason.
    await expect(agentVault.agentSpend(vault, allowlist, bob, 7n * ADA)).rejects.toThrow(/daily cap/);

    // 5. Spending the exact remainder works.
    const rest = await agentVault.agentSpend(vault, allowlist, bob, 6n * ADA);
    await waitForTx(provider, await submit(rest.built));
    vault = await current();
    expect(vault.lovelace).toBe(40n * ADA);
    expect(remainingToday(vault.datum, Date.now())).toBe(0n);

    // 6. The kill switch: while paused even a legitimate spend is rejected.
    //    (Use a fresh day's allowance: reset the counter as the owner first.)
    await waitForTx(provider, await submit(await ownerVault.ownerUpdate(vault, {})));
    vault = await current();
    expect(vault.datum.spent).toBe(0n);
    await setPaused(true);
    await expect(agentVault.agentSpend(vault, allowlist, alice, 1n * ADA)).rejects.toThrow();
    await setPaused(false);
    const resumed = await agentVault.agentSpend(vault, allowlist, alice, 1n * ADA);
    await waitForTx(provider, await submit(resumed.built));
    vault = await current();
    expect(vault.lovelace).toBe(39n * ADA);

    // 7. Revocation: the owner swaps in a new agent key. The old agent can no
    //    longer find a vault it controls.
    const stranger = await newWallet();
    await waitForTx(
      provider,
      await submit(await ownerVault.ownerUpdate(vault, { agentKeyHash: keyHash(stranger.address)! })),
    );
    expect(await agentVault.findVaults({ owner: keyHash(owner.address), agent: agentKh })).toHaveLength(0);

    // 8. The owner withdraws everything.
    const revoked = (await ownerVault.findVaults({ owner: keyHash(owner.address) }))[0]!;
    expect(revoked.lovelace).toBe(39n * ADA);
    await waitForTx(provider, await submit(await ownerVault.ownerWithdraw(revoked)));
    expect(await ownerVault.findVaults({ owner: keyHash(owner.address) })).toHaveLength(0);
  }, 900_000);
});
