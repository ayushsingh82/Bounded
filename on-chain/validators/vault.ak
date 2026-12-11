use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use merkle.{ProofStep}

// Agent spending vault.
//
// A script-locked ADA wallet. The OWNER sets the rules; an AI AGENT can pay
// out only within them. The chain enforces the limits, so a compromised agent
// key can lose at most one day's cap, and only to allowlisted recipients.
//
//   * agent-only:   an agent spend needs the agent's signature
//   * daily cap:    total spent per UTC day cannot exceed `daily_cap`
//   * allowlist:    recipient must be in the Merkle tree committed by `allowlist_root`
//   * expiry:       agent spends must be fully valid before `expiry`
//   * kill switch:  the contracts-library Settings `pause_protocol` flag freezes all agent spends
//   * owner:        the owner can spend or reconfigure the vault at any time, even when paused

pub const day_ms = 86_400_000

pub type VaultDatum {
  owner: ByteArray,
  agent: ByteArray,
  /// Maximum lovelace the agent may send per UTC day.
  daily_cap: Int,
  /// UTC day index (POSIX ms / 86_400_000) that `spent` refers to.
  window_day: Int,
  /// Lovelace already sent during `window_day`.
  spent: Int,
  /// Merkle root of allowed recipient addresses.
  allowlist_root: ByteArray,
  /// POSIX ms. Agent spends must have an upper validity bound at or before it.
  expiry: Int,
}

pub type VaultAction {
  AgentSpend { recipient: Address, amount: Int, proof: List<ProofStep> }
  OwnerAction
}

validator vault(settings_policy: PolicyId, settings_token_name: AssetName) {
  spend(
    datum: Option<VaultDatum>,
    redeemer: VaultAction,
    _own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    when redeemer is {
      OwnerAction -> list.has(tx.extra_signatories, d.owner)
      AgentSpend { .. } -> {
        // The agent signed.
        let signed = list.has(tx.extra_signatories, d.agent)
        // A finite validity range ending before expiry. The day is taken from
        // the lower bound, which can never be later than the real time, so the
        // agent cannot jump to a future day to reset its cap.
        expect Finite(lo) = tx.validity_range.lower_bound.bound_type
        expect Finite(hi) = tx.validity_range.upper_bound.bound_type
        let day = lo / day_ms
        let in_time = hi <= d.expiry && day >= d.window_day
        // Allowlist, cap, outputs and pause checks follow in later commits.
        signed && in_time
      }
    }
  }

  else(_) {
    fail
  }
}
