use aiken/collection/list
use aiken/interval.{Finite, between}
use cardano/address.{Address}
use cardano/assets.{
  AssetName, PolicyId, from_lovelace, lovelace_of, policies, without_lovelace,
}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input, placeholder,
}
use helpers.{mock_settings_input, test_settings_policy, test_settings_token_name}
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
        let live = !protocol_settings.read(tx, settings_policy, settings_token_name).pause_protocol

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
        let allowed =
          merkle.verify(d.allowlist_root, merkle.leaf_hash(recipient_data), proof)
            && recipient != own_address

        // 4. Cap: positive amount, and daily total stays within the cap.
        let spent_before =
          if day > d.window_day {
            0
          } else {
            d.spent
          }
        let spent_after = spent_before + amount
        let within_cap = amount > 0 && spent_after <= d.daily_cap

        // 5. Exactly one vault input, so one payment cannot satisfy two vaults.
        let one_vault_input =
          list.count(tx.inputs, fn(i) { i.output.address == own_address }) == 1

        // 6. Exactly one continuing output at the vault address: same rules, updated
        //    spend counter, ADA only, balance reduced by exactly `amount`.
        expect [continuing] =
          list.filter(tx.outputs, fn(o) { o.address == own_address })
        expect InlineDatum(raw) = continuing.datum
        expect next: VaultDatum = raw
        let datum_ok =
          next == VaultDatum {
            ..d,
            window_day: day,
            spent: spent_after,
          }
        let value_ok =
          lovelace_of(continuing.value) == lovelace_of(own_input.output.value) - amount && policies(
            without_lovelace(continuing.value),
          ) == [] && policies(without_lovelace(own_input.output.value)) == []

        // 7. The recipient actually receives `amount`.
        let paid =
          list.any(
            tx.outputs,
            fn(o) {
              o.address == recipient && lovelace_of(o.value) >= amount
            },
          )

        signed && live && in_time && allowed && within_cap && one_vault_input && datum_ok && value_ok && paid
      }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const owner_key = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const agent_key = #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"

const vault_hash = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

fn vault_address() -> Address {
  address.from_script(vault_hash)
}

fn alice() -> Address {
  address.from_verification_key(
    #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
  )
}

fn bob() -> Address {
  address.from_verification_key(
    #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
  )
}

fn mallory() -> Address {
  address.from_verification_key(
    #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  )
}

fn leaf_of(a: Address) -> ByteArray {
  let data: Data = a
  merkle.leaf_hash(data)
}

/// Tree over [alice, bob].
fn root() -> ByteArray {
  merkle.node_hash(leaf_of(alice()), leaf_of(bob()))
}

fn proof_alice() -> List<ProofStep> {
  [ProofStep { sibling: leaf_of(bob()), sibling_on_left: False }]
}

fn proof_bob() -> List<ProofStep> {
  [ProofStep { sibling: leaf_of(alice()), sibling_on_left: True }]
}

const day5 = 5

const ada = 1_000_000

fn base_datum() -> VaultDatum {
  VaultDatum {
    owner: owner_key,
    agent: agent_key,
    daily_cap: 10 * ada,
    window_day: day5,
    spent: 0,
    allowlist_root: root(),
    expiry: 9 * day_ms,
  }
}

const vault_ref_index = 0

fn vault_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: vault_ref_index,
  }
}

fn vault_input(datum: VaultDatum, lovelace: Int) -> Input {
  Input {
    output_reference: vault_ref(),
    output: Output {
      address: vault_address(),
      value: from_lovelace(lovelace),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn vault_output(datum: VaultDatum, lovelace: Int) -> Output {
  Output {
    address: vault_address(),
    value: from_lovelace(lovelace),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn pay_output(to: Address, lovelace: Int) -> Output {
  Output {
    address: to,
    value: from_lovelace(lovelace),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

/// A valid agent spend of `amount` from a 100 ADA vault during day 5.
fn spend_tx(amount: Int) -> Transaction {
  let d = base_datum()
  Transaction {
    ..placeholder,
    inputs: [vault_input(d, 100 * ada)],
    outputs: [
      vault_output(VaultDatum { ..d, spent: amount }, 100 * ada - amount),
      pay_output(alice(), amount),
    ],
    extra_signatories: [agent_key],
    validity_range: between(day5 * day_ms + 1000, day5 * day_ms + 600_000),
    reference_inputs: [mock_settings_input(False)],
  }
}

fn run(d: VaultDatum, r: VaultAction, tx: Transaction) -> Bool {
  vault.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(d),
    r,
    vault_ref(),
    tx,
  )
}

fn to_alice(amount: Int) -> VaultAction {
  AgentSpend { recipient: alice(), amount, proof: proof_alice() }
}

test success_agent_spend() {
  run(base_datum(), to_alice(4 * ada), spend_tx(4 * ada))
}

test success_exact_cap() {
  run(base_datum(), to_alice(10 * ada), spend_tx(10 * ada))
}

test success_second_recipient() {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(3 * ada),
      outputs: [
        vault_output(VaultDatum { ..d, spent: 3 * ada }, 97 * ada),
        pay_output(bob(), 3 * ada),
      ],
    }
  run(
    d,
    AgentSpend { recipient: bob(), amount: 3 * ada, proof: proof_bob() },
    tx,
  )
}

test success_spend_accumulates_within_day() {
  // 4 ADA already spent today, spend 6 more: exactly the cap.
  let d = VaultDatum { ..base_datum(), spent: 4 * ada }
  let tx =
    Transaction {
      ..spend_tx(6 * ada),
      inputs: [vault_input(d, 96 * ada)],
      outputs: [
        vault_output(VaultDatum { ..d, spent: 10 * ada }, 90 * ada),
        pay_output(alice(), 6 * ada),
      ],
    }
  run(d, to_alice(6 * ada), tx)
}

test fail_cumulative_over_cap() fail {
  let d = VaultDatum { ..base_datum(), spent: 4 * ada }
  let tx =
    Transaction {
      ..spend_tx(7 * ada),
      inputs: [vault_input(d, 96 * ada)],
      outputs: [
        vault_output(VaultDatum { ..d, spent: 11 * ada }, 89 * ada),
        pay_output(alice(), 7 * ada),
      ],
    }
  expect True = run(d, to_alice(7 * ada), tx)
}

test success_new_day_resets_cap() {
  // Spent the full cap on day 5; on day 6 the counter resets.
  let d = VaultDatum { ..base_datum(), spent: 10 * ada }
  let day6 = 6 * day_ms
  let tx =
    Transaction {
      ..spend_tx(5 * ada),
      inputs: [vault_input(d, 90 * ada)],
      outputs: [
        vault_output(
          VaultDatum { ..d, window_day: 6, spent: 5 * ada },
          85 * ada,
        ),
        pay_output(alice(), 5 * ada),
      ],
      validity_range: between(day6 + 1000, day6 + 600_000),
    }
  run(d, to_alice(5 * ada), tx)
}

test fail_new_day_without_resetting_counter() fail {
  // Day 6 but the continuing datum keeps adding to the old counter.
  let d = VaultDatum { ..base_datum(), spent: 10 * ada }
  let day6 = 6 * day_ms
  let tx =
    Transaction {
      ..spend_tx(5 * ada),
      inputs: [vault_input(d, 90 * ada)],
      outputs: [
        vault_output(
          VaultDatum { ..d, window_day: 6, spent: 15 * ada },
          85 * ada,
        ),
        pay_output(alice(), 5 * ada),
      ],
      validity_range: between(day6 + 1000, day6 + 600_000),
    }
  expect True = run(d, to_alice(5 * ada), tx)
}

test fail_agent_uses_earlier_day_to_dodge_counter() fail {
  // Window is on day 5; agent claims a validity range in day 4.
  let d = base_datum()
  let day4 = 4 * day_ms
  let tx =
    Transaction {
      ..spend_tx(4 * ada),
      validity_range: between(day4 + 1000, day4 + 600_000),
    }
  expect True = run(d, to_alice(4 * ada), tx)
}

test fail_over_daily_cap() fail {
  expect True = run(base_datum(), to_alice(11 * ada), spend_tx(11 * ada))
}

test fail_zero_amount() fail {
  expect True = run(base_datum(), to_alice(0), spend_tx(0))
}

test fail_negative_amount() fail {
  expect True = run(base_datum(), to_alice(-5 * ada), spend_tx(-5 * ada))
}

test fail_recipient_not_allowlisted() fail {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      outputs: [
        vault_output(VaultDatum { ..d, spent: 1 * ada }, 99 * ada),
        pay_output(mallory(), 1 * ada),
      ],
    }
  expect True =
    run(
      d,
      AgentSpend { recipient: mallory(), amount: 1 * ada, proof: proof_alice() },
      tx,
    )
}

test fail_proof_for_another_recipient() fail {
  // Alice's proof presented for Bob.
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      outputs: [
        vault_output(VaultDatum { ..d, spent: 1 * ada }, 99 * ada),
        pay_output(bob(), 1 * ada),
      ],
    }
  expect True =
    run(
      d,
      AgentSpend { recipient: bob(), amount: 1 * ada, proof: proof_alice() },
      tx,
    )
}

test fail_without_agent_signature() fail {
  let tx = Transaction { ..spend_tx(1 * ada), extra_signatories: [] }
  expect True = run(base_datum(), to_alice(1 * ada), tx)
}

test fail_signed_by_owner_not_agent_as_agent_spend() fail {
  // An agent spend must be signed by the agent, the owner's signature is not enough.
  let tx = Transaction { ..spend_tx(1 * ada), extra_signatories: [owner_key] }
  expect True = run(base_datum(), to_alice(1 * ada), tx)
}

test fail_after_expiry() fail {
  let d = VaultDatum { ..base_datum(), expiry: day5 * day_ms + 300_000 }
  expect True = run(d, to_alice(1 * ada), spend_tx(1 * ada))
}

test fail_unbounded_validity_range() fail {
  let tx = Transaction { ..spend_tx(1 * ada), validity_range: interval.everything }
  expect True = run(base_datum(), to_alice(1 * ada), tx)
}

test fail_when_protocol_paused() fail {
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      reference_inputs: [mock_settings_input(True)],
    }
  expect True = run(base_datum(), to_alice(1 * ada), tx)
}

test fail_without_settings_reference() fail {
  let tx = Transaction { ..spend_tx(1 * ada), reference_inputs: [] }
  expect True = run(base_datum(), to_alice(1 * ada), tx)
}

test fail_continuing_output_changes_cap() fail {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      outputs: [
        vault_output(
          VaultDatum { ..d, spent: 1 * ada, daily_cap: 1_000 * ada },
          99 * ada,
        ),
        pay_output(alice(), 1 * ada),
      ],
    }
  expect True = run(d, to_alice(1 * ada), tx)
}

test fail_continuing_output_changes_agent() fail {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      outputs: [
        vault_output(
          VaultDatum { ..d, spent: 1 * ada, agent: owner_key },
          99 * ada,
        ),
        pay_output(alice(), 1 * ada),
      ],
    }
  expect True = run(d, to_alice(1 * ada), tx)
}

test fail_continuing_output_changes_allowlist() fail {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      outputs: [
        vault_output(
          VaultDatum { ..d, spent: 1 * ada, allowlist_root: #"00" },
          99 * ada,
        ),
        pay_output(alice(), 1 * ada),
      ],
    }
  expect True = run(d, to_alice(1 * ada), tx)
}

test fail_vault_drained_more_than_amount() fail {
  // Declares 1 ADA but leaves only 50 ADA behind.
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      outputs: [
        vault_output(VaultDatum { ..d, spent: 1 * ada }, 50 * ada),
        pay_output(alice(), 1 * ada),
      ],
    }
  expect True = run(d, to_alice(1 * ada), tx)
}

test fail_recipient_underpaid() fail {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(5 * ada),
      outputs: [
        vault_output(VaultDatum { ..d, spent: 5 * ada }, 95 * ada),
        pay_output(alice(), 1 * ada),
      ],
    }
  expect True = run(d, to_alice(5 * ada), tx)
}

test fail_no_continuing_output() fail {
  let tx =
    Transaction { ..spend_tx(5 * ada), outputs: [pay_output(alice(), 5 * ada)] }
  expect True = run(base_datum(), to_alice(5 * ada), tx)
}

test fail_two_continuing_outputs() fail {
  let d = base_datum()
  let tx =
    Transaction {
      ..spend_tx(5 * ada),
      outputs: [
        vault_output(VaultDatum { ..d, spent: 5 * ada }, 95 * ada),
        vault_output(VaultDatum { ..d, spent: 5 * ada }, 2 * ada),
        pay_output(alice(), 5 * ada),
      ],
    }
  expect True = run(d, to_alice(5 * ada), tx)
}

test fail_two_vault_inputs_one_payment() fail {
  // Double satisfaction: two vault UTxOs spent, one payment.
  let d = base_datum()
  let second =
    Input {
      output_reference: OutputReference {
        transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
        output_index: 0,
      },
      output: Output {
        address: vault_address(),
        value: from_lovelace(100 * ada),
        datum: InlineDatum(d),
        reference_script: None,
      },
    }
  let tx =
    Transaction {
      ..spend_tx(5 * ada),
      inputs: [vault_input(d, 100 * ada), second],
    }
  expect True = run(d, to_alice(5 * ada), tx)
}

test fail_recipient_is_the_vault_itself() fail {
  // Even if someone put the vault address in the allowlist.
  let vault_leaf = leaf_of(vault_address())
  let d =
    VaultDatum {
      ..base_datum(),
      allowlist_root: merkle.node_hash(vault_leaf, leaf_of(bob())),
    }
  let tx =
    Transaction {
      ..spend_tx(1 * ada),
      inputs: [vault_input(d, 100 * ada)],
      outputs: [
        vault_output(VaultDatum { ..d, spent: 1 * ada }, 99 * ada),
        pay_output(vault_address(), 1 * ada),
      ],
    }
  expect True =
    run(
      d,
      AgentSpend {
        recipient: vault_address(),
        amount: 1 * ada,
        proof: [ProofStep { sibling: leaf_of(bob()), sibling_on_left: False }],
      },
      tx,
    )
}

test success_owner_can_withdraw_everything() {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(base_datum(), 100 * ada)],
      outputs: [pay_output(alice(), 100 * ada)],
      extra_signatories: [owner_key],
    }
  run(base_datum(), OwnerAction, tx)
}

test success_owner_can_act_while_paused() {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(base_datum(), 100 * ada)],
      outputs: [pay_output(alice(), 100 * ada)],
      extra_signatories: [owner_key],
      reference_inputs: [mock_settings_input(True)],
    }
  run(base_datum(), OwnerAction, tx)
}

test fail_owner_action_without_owner_signature() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(base_datum(), 100 * ada)],
      outputs: [pay_output(alice(), 100 * ada)],
      extra_signatories: [agent_key],
    }
  expect True = run(base_datum(), OwnerAction, tx)
}

// Cross-check with off-chain/src/merkle.ts: these hex values are printed by
// off-chain/src/merkle.test.ts. If either side changes its hashing, this fails.
test leaf_matches_offchain() {
  leaf_of(alice()) == #"61a49d8678a62889bbcd4daf1b138c943bdb9f3bec88fccc689ead643a01d312"
}

test root_matches_offchain() {
  root() == #"a05e787d8048a02d3dbd00ffa902ffaa42ed199d729e4dfc2ff20b03554d21e1"
}
