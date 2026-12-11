use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address}
use cardano/assets.{
  AssetName, PolicyId, lovelace_of, policies, without_lovelace,
}
use cardano/transaction.{InlineDatum, OutputReference, Transaction, find_input}
use merkle.{ProofStep}
use protocol_settings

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
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    when redeemer is {
      OwnerAction -> list.has(tx.extra_signatories, d.owner)
      AgentSpend { recipient, amount, proof } -> {
        // The vault UTxO being spent and its address.
        expect Some(own_input) = find_input(tx.inputs, own_ref)
        let own_address = own_input.output.address

        // 1. Only the agent, and only while the protocol is not paused.
        let signed = list.has(tx.extra_signatories, d.agent)
        let live = !protocol_settings.read(
          tx,
          settings_policy,
          settings_token_name,
        ).pause_protocol

        // 2. Time: a finite validity range ending before expiry. The day is taken
        //    from the lower bound, which can never be later than the real time,
        //    so the agent cannot jump to a future day to reset its cap.
        expect Finite(lo) = tx.validity_range.lower_bound.bound_type
        expect Finite(hi) = tx.validity_range.upper_bound.bound_type
        let day = lo / day_ms
        let in_time = hi <= d.expiry && day >= d.window_day

        // 3. Allowlist: the recipient is in the committed Merkle tree, and is
        //    not the vault itself.
        let recipient_data: Data = recipient
        let allowed = merkle.verify(
          d.allowlist_root,
          merkle.leaf_hash(recipient_data),
          proof,
        ) && recipient != own_address

        // 4. Cap: positive amount, and daily total stays within the cap.
        let spent_before = if day > d.window_day {
          0
        } else {
          d.spent
        }
        let spent_after = spent_before + amount
        let within_cap = amount > 0 && spent_after <= d.daily_cap

        // 5. Exactly one vault input, so one payment cannot satisfy two vaults.
        let one_vault_input = list.count(
          tx.inputs,
          fn(i) { i.output.address == own_address },
        ) == 1

        // 6. Exactly one continuing output at the vault address: same rules, updated
        //    spend counter, ADA only, balance reduced by exactly `amount`.
        expect [continuing] = list.filter(
          tx.outputs,
          fn(o) { o.address == own_address },
        )
        expect InlineDatum(raw) = continuing.datum
        expect next: VaultDatum = raw
        let datum_ok = next == VaultDatum {
          ..d,
          window_day: day,
          spent: spent_after,
        }
        let value_ok = lovelace_of(continuing.value) == lovelace_of(
          own_input.output.value,
        ) - amount && policies(without_lovelace(continuing.value)) == [] && policies(
          without_lovelace(own_input.output.value),
        ) == []

        // 7. The recipient actually receives `amount`.
        let paid = list.any(
          tx.outputs,
          fn(o) { o.address == recipient && lovelace_of(o.value) >= amount },
        )

        signed && live && in_time && allowed && within_cap && one_vault_input && datum_ok && value_ok && paid
      }
    }
  }

  else(_) {
    fail
  }
}
