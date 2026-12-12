// COPIED from off-chain/src by scripts/sync-onchain.mjs. Do not edit here.
import { blake2b } from "@noble/hashes/blake2b";
import {
  deserializeAddress,
  mPubKeyAddress,
  mScriptAddress,
  serializeData,
} from "@meshsdk/core";

// Merkle tree over recipient addresses, byte-for-byte compatible with
// on-chain/lib/merkle.ak:
//   leaf = blake2b_256(0x00 || serialise_data(address))
//   node = blake2b_256(0x01 || left || right)
// The cross-check lives in merkle.test.ts and on-chain/lib/merkle.ak.

export type ProofStep = { sibling: string; siblingOnLeft: boolean };

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const hash256 = (...parts: Uint8Array[]) =>
  hex(blake2b(Buffer.concat(parts), { dkLen: 32 }));

/** The address as the on-chain `Address` Plutus data (Mesh form). */
export function addressData(bech32: string) {
  const a = deserializeAddress(bech32);
  const stake = a.stakeCredentialHash || a.stakeScriptCredentialHash || undefined;
  const stakeIsScript = !a.stakeCredentialHash && !!a.stakeScriptCredentialHash;
  if (a.pubKeyHash) return mPubKeyAddress(a.pubKeyHash, stake, stakeIsScript);
  if (a.scriptHash) return mScriptAddress(a.scriptHash, stake, stakeIsScript);
  throw new Error(`Unsupported address: ${bech32}`);
}

/** Leaf hash of an address, hex. */
export function addressLeaf(bech32: string): string {
  const cbor = serializeData(addressData(bech32));
  return hash256(bytes("00"), bytes(cbor));
}

const nodeHash = (l: string, r: string) => hash256(bytes("01"), bytes(l), bytes(r));

/**
 * Build the tree. Leaves are sorted and de-duplicated so the root does not
 * depend on input order; an odd node at a level is carried up unchanged.
 */
function levels(addresses: string[]): { leaves: string[]; levels: string[][] } {
  const leaves = [...new Set(addresses.map(addressLeaf))].sort();
  if (leaves.length === 0) throw new Error("The allowlist is empty");
  const all: string[][] = [leaves];
  while (all[all.length - 1]!.length > 1) {
    const cur = all[all.length - 1]!;
    const next: string[] = [];
    for (let i = 0; i < cur.length; i += 2) {
      next.push(i + 1 < cur.length ? nodeHash(cur[i]!, cur[i + 1]!) : cur[i]!);
    }
    all.push(next);
  }
  return { leaves, levels: all };
}

/** Merkle root (hex) of the allowlist. */
export function allowlistRoot(addresses: string[]): string {
  const { levels: l } = levels(addresses);
  return l[l.length - 1]![0]!;
}

/** Proof (leaf to root) that `address` is in the allowlist. Throws if it is not. */
export function allowlistProof(addresses: string[], address: string): ProofStep[] {
  const { leaves, levels: l } = levels(addresses);
  let idx = leaves.indexOf(addressLeaf(address));
  if (idx < 0) throw new Error("Recipient is not in the allowlist");
  const proof: ProofStep[] = [];
  for (let lvl = 0; lvl < l.length - 1; lvl++) {
    const cur = l[lvl]!;
    const sib = idx % 2 === 0 ? idx + 1 : idx - 1;
    if (sib < cur.length) {
      proof.push({ sibling: cur[sib]!, siblingOnLeft: sib < idx });
    }
    idx = Math.floor(idx / 2);
  }
  return proof;
}

/** Verify a proof off-chain (the same fold as the validator). */
export function verifyProof(root: string, address: string, proof: ProofStep[]): boolean {
  let acc = addressLeaf(address);
  for (const s of proof) {
    acc = s.siblingOnLeft ? nodeHash(s.sibling, acc) : nodeHash(acc, s.sibling);
  }
  return acc === root;
}
