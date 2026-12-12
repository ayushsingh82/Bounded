import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { afterEach, describe, expect, it } from "vitest";

import { createHandler, HttpError, parsePayBody, type VaultService } from "./server.js";

const API_KEY = "test-api-key-0123456789";
const alice = serializeAddressObj(pubKeyAddress("a1".repeat(28)), 0);

const fakeService = (over: Partial<VaultService> = {}): VaultService => ({
  state: async () => ({
    vaultAddress: "addr_test1vault",
    agentKeyHash: "b".repeat(56),
    network: "preprod",
    found: true,
    dailyCapLovelace: "10000000",
  }),
  allowlist: () => [alice],
  pay: async (recipient, lovelace) => ({
    txHash: "f".repeat(64),
    paidLovelace: lovelace.toString(),
    recipient,
    remainingTodayLovelace: "0",
  }),
  ...over,
});

let server: Server | undefined;
async function start(service: VaultService): Promise<string> {
  server = createServer(createHandler(service, API_KEY));
  await new Promise<void>((r) => server!.listen(0, r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

const post = (base: string, body: string, key: string | null = API_KEY) =>
  fetch(`${base}/pay`, {
    method: "POST",
    headers: key === null ? {} : { authorization: `Bearer ${key}` },
    body,
  });

describe("parsePayBody", () => {
  it("accepts a valid body", () => {
    expect(parsePayBody(JSON.stringify({ recipient: alice, lovelace: "2000000" }))).toEqual({
      recipient: alice,
      lovelace: 2_000_000n,
    });
  });
  it.each([
    ["not json", "nope"],
    ["not an object", "5"],
    ["missing recipient", JSON.stringify({ lovelace: "1" })],
    ["bad address", JSON.stringify({ recipient: "hello", lovelace: "1" })],
    ["zero", JSON.stringify({ recipient: alice, lovelace: "0" })],
    ["negative", JSON.stringify({ recipient: alice, lovelace: "-5" })],
    ["decimal", JSON.stringify({ recipient: alice, lovelace: "1.5" })],
    ["huge", JSON.stringify({ recipient: alice, lovelace: "9".repeat(30) })],
    ["missing amount", JSON.stringify({ recipient: alice })],
  ])("rejects %s with 400", (_name, body) => {
    try {
      parsePayBody(body);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      expect((e as HttpError).status).toBe(400);
    }
  });
});

describe("agent endpoint", () => {
  it("GET /health and /vault are public", async () => {
    const base = await start(fakeService());
    expect((await fetch(`${base}/health`)).status).toBe(200);
    const vault = await (await fetch(`${base}/vault`)).json();
    expect(vault.dailyCapLovelace).toBe("10000000");
  });

  it("GET /allowlist lists recipients", async () => {
    const base = await start(fakeService());
    expect(await (await fetch(`${base}/allowlist`)).json()).toEqual({ recipients: [alice] });
  });

  it("POST /pay needs the API key", async () => {
    const base = await start(fakeService());
    const body = JSON.stringify({ recipient: alice, lovelace: "1000000" });
    expect((await post(base, body, null)).status).toBe(401);
    expect((await post(base, body, "wrong-key-wrong-key")).status).toBe(401);
    expect((await post(base, body)).status).toBe(200);
  });

  it("POST /pay returns the tx hash", async () => {
    const base = await start(fakeService());
    const res = await post(base, JSON.stringify({ recipient: alice, lovelace: 3000000 }));
    expect(await res.json()).toMatchObject({ txHash: "f".repeat(64), paidLovelace: "3000000" });
  });

  it("POST /pay validates input before touching the chain", async () => {
    let called = false;
    const base = await start(
      fakeService({
        pay: async () => {
          called = true;
          throw new Error("should not run");
        },
      }),
    );
    expect((await post(base, "{}")).status).toBe(400);
    expect(called).toBe(false);
  });

  it("passes rule refusals through as their status", async () => {
    const base = await start(
      fakeService({
        pay: async () => {
          throw new HttpError(422, "over the daily cap: 0 lovelace left today");
        },
      }),
    );
    const res = await post(base, JSON.stringify({ recipient: alice, lovelace: "1" }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/daily cap/);
  });

  it("hides internal errors", async () => {
    const base = await start(
      fakeService({
        pay: async () => {
          throw new Error("secret stack detail");
        },
      }),
    );
    const res = await post(base, JSON.stringify({ recipient: alice, lovelace: "1" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret/);
  });

  it("rejects oversized bodies", async () => {
    const base = await start(fakeService());
    const res = await post(base, "x".repeat(10_000));
    expect(res.status).toBe(413);
  });

  it("404s unknown routes", async () => {
    const base = await start(fakeService());
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});
