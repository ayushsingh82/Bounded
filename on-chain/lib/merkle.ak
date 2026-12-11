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

// --------------------------------- TESTS --------------------------------------

fn data_of(x: Int) -> Data {
  let d: Data = x
  d
}

test single_leaf_tree() {
  let l = leaf_hash(data_of(1))
  verify(l, l, [])
}

test two_leaf_tree_both_sides() {
  let a = leaf_hash(data_of(1))
  let b = leaf_hash(data_of(2))
  let root = node_hash(a, b)
  verify(root, a, [ProofStep { sibling: b, sibling_on_left: False }]) && verify(
    root,
    b,
    [ProofStep { sibling: a, sibling_on_left: True }],
  )
}

test four_leaf_tree() {
  let a = leaf_hash(data_of(1))
  let b = leaf_hash(data_of(2))
  let c = leaf_hash(data_of(3))
  let d = leaf_hash(data_of(4))
  let root = node_hash(node_hash(a, b), node_hash(c, d))
  verify(
    root,
    c,
    [
      ProofStep { sibling: d, sibling_on_left: False },
      ProofStep { sibling: node_hash(a, b), sibling_on_left: True },
    ],
  )
}

test fail_leaf_not_in_tree() {
  let a = leaf_hash(data_of(1))
  let b = leaf_hash(data_of(2))
  let outsider = leaf_hash(data_of(99))
  let root = node_hash(a, b)
  !verify(root, outsider, [ProofStep { sibling: b, sibling_on_left: False }])
}

test fail_wrong_side() {
  let a = leaf_hash(data_of(1))
  let b = leaf_hash(data_of(2))
  let root = node_hash(a, b)
  !verify(root, a, [ProofStep { sibling: b, sibling_on_left: True }])
}

test leaf_hash_is_domain_separated() {
  // The leaf prefix means a leaf hash can never equal a plain hash of the data,
  // nor an inner-node hash built from the same bytes.
  let d = data_of(1)
  leaf_hash(d) != blake2b_256(builtin.serialise_data(d))
}
