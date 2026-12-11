use aiken/builtin
use aiken/collection/list
use aiken/crypto.{blake2b_256}
use aiken/primitive/bytearray

// Binary Merkle tree over arbitrary data, used for the recipient allowlist.
// Leaves and inner nodes use different one-byte prefixes (domain separation),
// so an inner node can never be passed off as a leaf (second-preimage attack).

/// One step of a proof: the sibling hash and which side it sits on.
pub type ProofStep {
  sibling: ByteArray,
  sibling_on_left: Bool,
}

pub fn leaf_hash(data: Data) -> ByteArray {
  blake2b_256(bytearray.concat(#"00", builtin.serialise_data(data)))
}

pub fn node_hash(left: ByteArray, right: ByteArray) -> ByteArray {
  blake2b_256(bytearray.concat(#"01", bytearray.concat(left, right)))
}

/// Fold the proof from leaf to root and compare with the expected root.
pub fn verify(root: ByteArray, leaf: ByteArray, proof: List<ProofStep>) -> Bool {
  let computed =
    list.foldl(
      proof,
      leaf,
      fn(step, acc) {
        if step.sibling_on_left {
          node_hash(step.sibling, acc)
        } else {
          node_hash(acc, step.sibling)
        }
      },
    )
  computed == root
}
