import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

import { deserializeAddress } from "@meshsdk/core";

import {
  createWalletFromEnv,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  waitForTx,
} from "./node.js";
import { allowlistRoot } from "./merkle.js";
import { ProtocolSettings } from "./settings.js";
import { remainingToday, unitOf, VaultContract } from "./vault.js";

// The public agent endpoint. An AI agent (or anything holding the API key) asks
// for a payment; the service builds, signs and submits the vault spend with the
// agent's key. It is only a convenience layer: the rules (cap, allowlist,
// expiry, pause) are enforced by the validator on chain, so a bug or a stolen
// API key here can never move more than the vault's own limits allow.
//
//   GET  /health      liveness + which network, vault script address, agent key
//   GET  /vault       the vault's limits, what is spent today and what is left
//   GET  /allowlist   the recipients the agent may pay
//   POST /pay         { "recipient": "addr...", "lovelace": "2000000" }
//                     add "asset": "token" to pay from the token vault; the
//                     amount is then in the token's smallest unit
//                     needs `Authorization: Bearer <API_KEY>`

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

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
  allowlistRoot?: string;
  allowlistMatchesChain?: boolean;
  utxo?: string;
  feesDueLovelace?: string;
  feeBps?: number;
  /** The same agent's token (stablecoin) vault, if the owner made one. */
  token?: TokenState;
};

export type TokenState = {
  unit: string;
  ticker: string;
  balance: string;
  dailyCap: string;
  spentToday: string;
  remainingToday: string;
  feesDue: string;
};

export type Asset = "ada" | "token";

export type PayResult = {
  txHash: string;
  paidLovelace: string;
  recipient: string;
  remainingTodayLovelace: string;
};

/** What the HTTP layer needs from the chain side. Faked in the tests. */
export interface VaultService {
  state(): Promise<VaultState>;
  allowlist(): string[];
  pay(recipient: string, lovelace: bigint, asset?: Asset): Promise<PayResult>;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
};

const MAX_BODY = 4096;

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const sameSecret = (given: string, expected: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Parse and validate a POST /pay body. Exported for tests. */
export function parsePayBody(raw: string): { recipient: string; lovelace: bigint; asset?: Asset } {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "body must be JSON");
  }
  if (typeof body !== "object" || body === null) throw new HttpError(400, "body must be a JSON object");
  const { recipient, lovelace, asset } = body as Record<string, unknown>;
  if (asset !== undefined && asset !== "ada" && asset !== "token") {
    throw new HttpError(400, 'asset must be "ada" or "token"');
  }
  if (typeof recipient !== "string" || recipient.length === 0 || recipient.length > 120) {
    throw new HttpError(400, "recipient must be a bech32 address string");
  }
  try {
    deserializeAddress(recipient);
  } catch {
    throw new HttpError(400, "recipient is not a valid Cardano address");
  }
  if (typeof lovelace !== "string" && typeof lovelace !== "number") {
    throw new HttpError(400, 'lovelace must be a whole number (string or number), e.g. "2000000"');
  }
  if (!/^[0-9]{1,15}$/.test(String(lovelace))) {
    throw new HttpError(400, "lovelace must be a positive whole number");
  }
  const amount = BigInt(String(lovelace));
  if (amount <= 0n) throw new HttpError(400, "lovelace must be positive");
  return { recipient, lovelace: amount, ...(asset === "token" && { asset }) };
}

/** The request handler. `apiKey` guards POST /pay. */
export function createHandler(service: VaultService, apiKey: string): RequestListener {
  return async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = `${req.method} ${url.pathname}`;
      switch (route) {
        case "GET /health": {
          const s = await service.state();
          return json(res, 200, {
            ok: true,
            network: s.network,
            vaultAddress: s.vaultAddress,
            agentKeyHash: s.agentKeyHash,
          });
        }
        case "GET /vault":
          return json(res, 200, await service.state());
        case "GET /allowlist":
          return json(res, 200, { recipients: service.allowlist() });
        case "POST /pay": {
          const auth = req.headers.authorization ?? "";
          if (!auth.startsWith("Bearer ") || !sameSecret(auth.slice(7), apiKey)) {
            throw new HttpError(401, "missing or wrong API key");
          }
          const { recipient, lovelace, asset } = parsePayBody(await readBody(req));
          return json(res, 200, await service.pay(recipient, lovelace, asset));
        }
        default:
          throw new HttpError(404, `no route for ${route}`);
      }
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      console.error("unhandled error:", e);
      return json(res, 500, { error: "internal error" });
    }
  };
}

// ----------------------------- the real service ------------------------------

/**
 * Errors that mean "the request was refused by the rules" rather than "the
 * service broke", so callers get a 4xx with the reason.
 */
const RULE_ERRORS =
  /allowlist|daily cap|positive|expired|holds less|clock is behind|Settings UTxO/i;

export function createVaultService(deps: {
  vault: VaultContract;
  settings: ProtocolSettings;
  provider: Parameters<typeof waitForTx>[0];
  ownerKeyHash: string;
  agentKeyHash: string;
  network: string;
  loadAllowlist: () => string[];
}): VaultService {
  const { vault, settings, provider, ownerKeyHash, agentKeyHash, network, loadAllowlist } = deps;
  const vaultAddress = vault.scripts().address;

  // One spend at a time: each spend consumes the vault UTxO and creates the next,
  // so a second one must wait until the first is on chain.
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };

  const findOurs = async (asset: Asset = "ada") => {
    const all = await vault.findVaults({ owner: ownerKeyHash, agent: agentKeyHash });
    const found = all.filter((v) => (unitOf(v.datum) === "") === (asset === "ada"));
    return found.length === 1 ? found[0]! : undefined;
  };

  const tokenState = async (now: number): Promise<TokenState | undefined> => {
    const v = await findOurs("token");
    if (!v) return;
    const left = remainingToday(v.datum, now);
    return {
      unit: unitOf(v.datum),
      ticker: Buffer.from(v.datum.assetName, "hex").toString("utf8") || "token",
      balance: v.amount.toString(),
      dailyCap: v.datum.dailyCap.toString(),
      spentToday: (v.datum.dailyCap - left).toString(),
      remainingToday: left.toString(),
      feesDue: v.datum.feesDue.toString(),
    };
  };

  return {
    allowlist: loadAllowlist,

    async state() {
      const base = { vaultAddress, agentKeyHash, network };
      const v = await findOurs();
      if (!v) return { ...base, found: false };
      const now = Date.now();
      let matches = false;
      try {
        matches = allowlistRoot(loadAllowlist()) === v.datum.allowlistRoot;
      } catch {
        matches = false;
      }
      const spentToday = v.datum.dailyCap - remainingToday(v.datum, now);
      return {
        ...base,
        found: true,
        lovelace: v.lovelace.toString(),
        dailyCapLovelace: v.datum.dailyCap.toString(),
        spentTodayLovelace: spentToday.toString(),
        remainingTodayLovelace: remainingToday(v.datum, now).toString(),
        expiry: Number(v.datum.expiry),
        expired: BigInt(now) > v.datum.expiry,
        paused: (await settings.read()).paused,
        allowlistRoot: v.datum.allowlistRoot,
        feesDueLovelace: v.datum.feesDue.toString(),
        feeBps: Number(vault.fee.bps),
        allowlistMatchesChain: matches,
        utxo: `${v.utxo.input.txHash}#${v.utxo.input.outputIndex}`,
        token: await tokenState(now),
      };
    },

    pay(recipient, lovelace, asset) {
      return exclusive(async () => {
        const v = await findOurs(asset);
        if (!v) throw new HttpError(409, "no vault for this agent (revoked, empty or not created)");
        const allowlist = loadAllowlist();
        if (allowlistRoot(allowlist) !== v.datum.allowlistRoot) {
          throw new HttpError(409, "the allowlist file does not match the vault's on-chain allowlist root");
        }
        try {
          const { built, next } = await vault.agentSpend(v, allowlist, recipient, lovelace);
          await built.sign();
          await built.submit();
          await waitForTx(provider, built.txHash, undefined, 180_000);
          return {
            txHash: built.txHash,
            paidLovelace: lovelace.toString(),
            recipient,
            remainingTodayLovelace: (next.dailyCap - next.spent).toString(),
          };
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          if (RULE_ERRORS.test(message)) throw new HttpError(422, message.split("\n")[0]!.slice(0, 300));
          throw e;
        }
      });
    },
  };
}

// ---------------------------------- main -------------------------------------

async function main(): Promise<void> {
  // The server signs as the AGENT. The owner key never touches this process.
  const agentMnemonic = (process.env.AGENT_MNEMONIC ?? "").trim();
  const apiKey = (process.env.API_KEY ?? "").trim();
  const ownerKeyHash = (process.env.OWNER_KEY_HASH ?? "").trim();
  const allowlistFile = process.env.ALLOWLIST_FILE ?? "allowlist.json";
  const port = Number(process.env.PORT ?? 8787);
  const missing = [
    !agentMnemonic && "AGENT_MNEMONIC",
    apiKey.length < 16 && "API_KEY (at least 16 characters)",
    !/^[0-9a-f]{56}$/.test(ownerKeyHash) && "OWNER_KEY_HASH (56 hex chars; `just vault-owner-key`)",
  ].filter(Boolean);
  if (missing.length > 0) {
    console.error(`Missing or invalid: ${missing.join(", ")}. See off-chain/.env.example.`);
    process.exit(1);
  }

  process.env.MNEMONIC = agentMnemonic;
  const loaded = loadEnv();
  if (!loaded.ok) {
    console.error(`Missing environment: ${loaded.missing.join(", ")}`);
    process.exit(1);
  }
  const deployment = loadDeployment();
  if (!deployment) {
    console.error("No settings.json. Run `just settings-init` (as the owner) first.");
    process.exit(1);
  }

  const { wallet, provider } = await createWalletFromEnv(loaded.env);
  const network = await resolveNetwork(loaded.env, provider);
  const settings = new ProtocolSettings({ provider, wallet, network, deployment });
  const vault = new VaultContract({ provider, network, wallet, settings: settings.ref });
  const { pubKeyHash } = deserializeAddress(await wallet.getChangeAddress());

  const service = createVaultService({
    vault,
    settings,
    provider,
    ownerKeyHash,
    agentKeyHash: pubKeyHash,
    network: loaded.env.provider.kind === "yaci" ? "devnet" : loaded.env.network,
    loadAllowlist: () => JSON.parse(readFileSync(allowlistFile, "utf-8")) as string[],
  });

  createServer(createHandler(service, apiKey)).listen(port, () => {
    console.log(`agent vault endpoint on :${port} (${loaded.env.provider.kind === "yaci" ? "devnet" : loaded.env.network})`);
    console.log(`vault script address: ${vault.scripts().address}`);
    console.log(`agent key hash:       ${pubKeyHash}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
