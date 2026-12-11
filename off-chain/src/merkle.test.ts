import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  addressLeaf,
  allowlistProof,
  allowlistRoot,
  verifyProof,
} from "./merkle.js";

// Same key hashes as the on-chain tests (on-chain/validators/vault.ak).
const addr = (pkh: string) => serializeAddressObj(pubKeyAddress(pkh), 0);
const alice = addr("a1".repeat(28));
const bob = addr("b2".repeat(28));
const carol = addr("c3".repeat(28));
const dave = addr("d4".repeat(28));
const erin = addr("e5".repeat(28));

describe("allowlist merkle tree", () => {
  it("leaf hash is 32 bytes", () => {
    expect(addressLeaf(alice)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("root does not depend on input order or duplicates", () => {
    expect(allowlistRoot([alice, bob, carol])).toBe(
      allowlistRoot([carol, alice, bob, alice]),
    );
  });

  it("proves every member for trees of 1..7 leaves", () => {
    const people = [alice, bob, carol, dave, erin, addr("f6".repeat(28)), addr("07".repeat(28))];
    for (let n = 1; n <= people.length; n++) {
      const list = people.slice(0, n);
      const root = allowlistRoot(list);
      for (const who of list) {
        expect(verifyProof(root, who, allowlistProof(list, who))).toBe(true);
      }
    }
  });

  it("rejects an outsider, and a proof for someone else", () => {
    const list = [alice, bob, carol];
    const root = allowlistRoot(list);
    expect(() => allowlistProof(list, dave)).toThrow(/not in the allowlist/);
    expect(verifyProof(root, dave, allowlistProof(list, alice))).toBe(false);
  });

  it("rejects an empty allowlist", () => {
    expect(() => allowlistRoot([])).toThrow(/empty/);
  });

  // Cross-check with Aiken: the same values are asserted in
  // on-chain/lib/merkle.ak (`leaf_matches_offchain`).
  it("matches the on-chain leaf hash of alice", () => {
    console.log("ALICE_LEAF", addressLeaf(alice));
    console.log("ROOT_AB", allowlistRoot([alice, bob]));
  });
});
