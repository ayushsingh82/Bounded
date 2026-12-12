use aiken/collection/list
use aiken/interval.{Finite, between}
use cardano/address.{Address, VerificationKey}
use cardano/assets.{
  AssetName, Assets, PolicyId, from_lovelace, lovelace_of, policies,
  without_lovelace,
}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use helpers.{
  mock_settings_input, test_settings_policy, test_settings_token_name,
}
use merkle.{ProofStep}
use protocol_settings

// Agent spending vault.
//
// A script-locked wallet holding ADA, or one native token such as a stablecoin. The OWNER sets the rules; an AI AGENT can pay
// out only within them. The chain enforces the limits, so a compromised agent
// key can lose at most one day's cap, and only to allowlisted recipients.
//
//   * agent-only:   an agent spend needs the agent's signature
//   * daily cap:    total spent per UTC day cannot exceed `daily_cap`
//   * allowlist:    recipient must be in the Merkle tree committed by `allowlist_root`
//   * expiry:       agent spends must be fully valid before `expiry`
//   * kill switch:  the contracts-library Settings `pause_protocol` flag freezes all agent spends
//   * owner:        the owner can spend or reconfigure the vault at any time, even when paused
//   * fee:          each agent payment adds `fee_bps` of its amount to `fees_due`
//
// The fee is recorded, not paid, at spend time: an output cannot hold much less
// than 1 ADA, far more than the fee on a small payment. The collector takes the
// total once it reaches `min_fee_payout`, and the owner cannot empty the vault
// or erase the debt without paying it.

pub const day_ms = 86_400_000

/// Below this a fee cannot be paid out in its own output, so it is not enforced.
pub const min_fee_payout = 1_000_000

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
  /// Fees earned by agent payments and not yet paid to the collector.
  fees_due: Int,
  /// The asset the vault pays in. Both empty means ADA. Caps, the spend
  /// counter, amounts and fees are all in this asset's smallest unit.
  asset_policy: PolicyId,
  asset_name: AssetName,
}

/// How much of the vault's asset a value holds.
fn held(d: VaultDatum, value: Assets) -> Int {
  if d.asset_policy == "" {
    lovelace_of(value)
  } else {
    assets.quantity_of(value, d.asset_policy, d.asset_name)
  }
}

/// A vault holds only ADA and, for a token vault, that one token.
fn only_vault_asset(d: VaultDatum, value: Assets) -> Bool {
  if d.asset_policy == "" {
    policies(without_lovelace(value)) == []
  } else {
    without_lovelace(value) == assets.from_asset(
      d.asset_policy,
      d.asset_name,
      held(d, value),
    )
  }
}

/// The new vault output keeps the right amounts: exactly `taken` less of the
/// asset. A token vault's ADA may not go down, so the sender of a token pays
/// the ADA its output must carry.
fn kept_value(d: VaultDatum, before: Assets, after: Assets, taken: Int) -> Bool {
  held(d, after) == held(d, before) - taken && only_vault_asset(d, before) && only_vault_asset(
    d,
    after,
  ) && ( d.asset_policy == "" || lovelace_of(after) >= lovelace_of(before) )
}

pub type VaultAction {
  AgentSpend { recipient: Address, amount: Int, proof: List<ProofStep> }
  OwnerAction
  CollectFees
}

validator vault(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  fee_collector: ByteArray,
  fee_bps: Int,
) {
  spend(
    datum: Option<VaultDatum>,
    redeemer: VaultAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    // The vault UTxO being spent and its address.
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    let own_address = own_input.output.address
    // Exactly one vault input, so one output cannot satisfy two vaults.
    let one_vault_input = list.count(
      tx.inputs,
      fn(i) { i.output.address == own_address },
    ) == 1
    let continuing_outputs = list.filter(
      tx.outputs,
      fn(o) { o.address == own_address },
    )

    when redeemer is {
      // The owner can do anything, but cannot walk away from a payable fee:
      // either pay it, or keep it recorded on a single continuing vault.
      OwnerAction -> {
        let settled = d.fees_due < min_fee_payout || one_vault_input && (
          list.any(
            tx.outputs,
            fn(o) {
              o.address.payment_credential == VerificationKey(fee_collector) && held(
                d,
                o.value,
              ) >= d.fees_due
            },
          ) || when continuing_outputs is {
            [kept] ->
              when kept.datum is {
                InlineDatum(raw) -> {
                  expect next: VaultDatum = raw
                  next.fees_due >= d.fees_due && next.asset_policy == d.asset_policy && next.asset_name == d.asset_name && held(
                    d,
                    kept.value,
                  ) >= next.fees_due
                }
                _ -> False
              }
            _ -> False
          }
        )
        list.has(tx.extra_signatories, d.owner) && settled
      }
      // The collector takes exactly what is owed and changes nothing else.
      CollectFees -> {
        expect [continuing] = continuing_outputs
        expect InlineDatum(raw) = continuing.datum
        expect next: VaultDatum = raw
        list.has(tx.extra_signatories, fee_collector) && one_vault_input && d.fees_due >= min_fee_payout && next == VaultDatum {
          ..d,
          fees_due: 0,
        } && kept_value(d, own_input.output.value, continuing.value, d.fees_due)
      }
      AgentSpend { recipient, amount, proof } -> {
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

        // 5. The fee is added to what the vault owes. A negative starting value
        //    would be a way to dodge it.
        let fees_after = d.fees_due + amount * fee_bps / 10_000

        // 6. Exactly one continuing output at the vault address: same rules, updated
        //    spend counter and fee total, only the vault's asset, that asset reduced by exactly `amount`.
        expect [continuing] = continuing_outputs
        expect InlineDatum(raw) = continuing.datum
        expect next: VaultDatum = raw
        let datum_ok = next == VaultDatum {
          ..d,
          window_day: day,
          spent: spent_after,
          fees_due: fees_after,
        }
        let fees_ok = d.fees_due >= 0 && held(d, continuing.value) >= fees_after
        let value_ok = kept_value(
          d,
          own_input.output.value,
          continuing.value,
          amount,
        )

        // 7. The recipient actually receives `amount`.
        let paid = list.any(
          tx.outputs,
          fn(o) { o.address == recipient && held(d, o.value) >= amount },
        )

        signed && live && in_time && allowed && within_cap && one_vault_input && datum_ok && value_ok && fees_ok && paid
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
    fees_due: 0,
    asset_policy: "",
    asset_name: "",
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

const collector_key =
  #"0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c"

fn run_with(bps: Int, d: VaultDatum, r: VaultAction, tx: Transaction) -> Bool {
  vault.spend(
    test_settings_policy,
    test_settings_token_name,
    collector_key,
    bps,
    Some(d),
    r,
    vault_ref(),
    tx,
  )
}

/// The rule tests below run with no fee; the fee has its own tests at 1%.
fn run(d: VaultDatum, r: VaultAction, tx: Transaction) -> Bool {
  run_with(0, d, r, tx)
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
  let tx = Transaction {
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
  let tx = Transaction {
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
  let tx = Transaction {
    ..spend_tx(7 * ada),
    inputs: [vault_input(d, 96 * ada)],
    outputs: [
      vault_output(VaultDatum { ..d, spent: 11 * ada }, 89 * ada),
      pay_output(alice(), 7 * ada),
    ],
  }
  expect run(d, to_alice(7 * ada), tx)
}

test success_new_day_resets_cap() {
  // Spent the full cap on day 5; on day 6 the counter resets.
  let d = VaultDatum { ..base_datum(), spent: 10 * ada }
  let day6 = 6 * day_ms
  let tx = Transaction {
    ..spend_tx(5 * ada),
    inputs: [vault_input(d, 90 * ada)],
    outputs: [
      vault_output(VaultDatum { ..d, window_day: 6, spent: 5 * ada }, 85 * ada),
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
  let tx = Transaction {
    ..spend_tx(5 * ada),
    inputs: [vault_input(d, 90 * ada)],
    outputs: [
      vault_output(VaultDatum { ..d, window_day: 6, spent: 15 * ada }, 85 * ada),
      pay_output(alice(), 5 * ada),
    ],
    validity_range: between(day6 + 1000, day6 + 600_000),
  }
  expect run(d, to_alice(5 * ada), tx)
}

test fail_agent_uses_earlier_day_to_dodge_counter() fail {
  // Window is on day 5; agent claims a validity range in day 4.
  let d = base_datum()
  let day4 = 4 * day_ms
  let tx = Transaction {
    ..spend_tx(4 * ada),
    validity_range: between(day4 + 1000, day4 + 600_000),
  }
  expect run(d, to_alice(4 * ada), tx)
}

test fail_over_daily_cap() fail {
  expect run(base_datum(), to_alice(11 * ada), spend_tx(11 * ada))
}

test fail_zero_amount() fail {
  expect run(base_datum(), to_alice(0), spend_tx(0))
}

test fail_negative_amount() fail {
  expect run(base_datum(), to_alice(-5 * ada), spend_tx(-5 * ada))
}

test fail_recipient_not_allowlisted() fail {
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(1 * ada),
    outputs: [
      vault_output(VaultDatum { ..d, spent: 1 * ada }, 99 * ada),
      pay_output(mallory(), 1 * ada),
    ],
  }
  expect
    run(
      d,
      AgentSpend { recipient: mallory(), amount: 1 * ada, proof: proof_alice() },
      tx,
    )
}

test fail_proof_for_another_recipient() fail {
  // Alice's proof presented for Bob.
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(1 * ada),
    outputs: [
      vault_output(VaultDatum { ..d, spent: 1 * ada }, 99 * ada),
      pay_output(bob(), 1 * ada),
    ],
  }
  expect
    run(
      d,
      AgentSpend { recipient: bob(), amount: 1 * ada, proof: proof_alice() },
      tx,
    )
}

test fail_without_agent_signature() fail {
  let tx = Transaction { ..spend_tx(1 * ada), extra_signatories: [] }
  expect run(base_datum(), to_alice(1 * ada), tx)
}

test fail_signed_by_owner_not_agent_as_agent_spend() fail {
  // An agent spend must be signed by the agent, the owner's signature is not enough.
  let tx = Transaction { ..spend_tx(1 * ada), extra_signatories: [owner_key] }
  expect run(base_datum(), to_alice(1 * ada), tx)
}

test fail_after_expiry() fail {
  let d = VaultDatum { ..base_datum(), expiry: day5 * day_ms + 300_000 }
  expect run(d, to_alice(1 * ada), spend_tx(1 * ada))
}

test fail_unbounded_validity_range() fail {
  let tx = Transaction {
    ..spend_tx(1 * ada),
    validity_range: interval.everything,
  }
  expect run(base_datum(), to_alice(1 * ada), tx)
}

test fail_when_protocol_paused() fail {
  let tx = Transaction {
    ..spend_tx(1 * ada),
    reference_inputs: [mock_settings_input(True)],
  }
  expect run(base_datum(), to_alice(1 * ada), tx)
}

test fail_without_settings_reference() fail {
  let tx = Transaction { ..spend_tx(1 * ada), reference_inputs: [] }
  expect run(base_datum(), to_alice(1 * ada), tx)
}

test fail_continuing_output_changes_cap() fail {
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(1 * ada),
    outputs: [
      vault_output(
        VaultDatum { ..d, spent: 1 * ada, daily_cap: 1_000 * ada },
        99 * ada,
      ),
      pay_output(alice(), 1 * ada),
    ],
  }
  expect run(d, to_alice(1 * ada), tx)
}

test fail_continuing_output_changes_agent() fail {
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(1 * ada),
    outputs: [
      vault_output(
        VaultDatum { ..d, spent: 1 * ada, agent: owner_key },
        99 * ada,
      ),
      pay_output(alice(), 1 * ada),
    ],
  }
  expect run(d, to_alice(1 * ada), tx)
}

test fail_continuing_output_changes_allowlist() fail {
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(1 * ada),
    outputs: [
      vault_output(
        VaultDatum { ..d, spent: 1 * ada, allowlist_root: #"00" },
        99 * ada,
      ),
      pay_output(alice(), 1 * ada),
    ],
  }
  expect run(d, to_alice(1 * ada), tx)
}

test fail_vault_drained_more_than_amount() fail {
  // Declares 1 ADA but leaves only 50 ADA behind.
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(1 * ada),
    outputs: [
      vault_output(VaultDatum { ..d, spent: 1 * ada }, 50 * ada),
      pay_output(alice(), 1 * ada),
    ],
  }
  expect run(d, to_alice(1 * ada), tx)
}

test fail_recipient_underpaid() fail {
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(5 * ada),
    outputs: [
      vault_output(VaultDatum { ..d, spent: 5 * ada }, 95 * ada),
      pay_output(alice(), 1 * ada),
    ],
  }
  expect run(d, to_alice(5 * ada), tx)
}

test fail_no_continuing_output() fail {
  let tx = Transaction {
    ..spend_tx(5 * ada),
    outputs: [pay_output(alice(), 5 * ada)],
  }
  expect run(base_datum(), to_alice(5 * ada), tx)
}

test fail_two_continuing_outputs() fail {
  let d = base_datum()
  let tx = Transaction {
    ..spend_tx(5 * ada),
    outputs: [
      vault_output(VaultDatum { ..d, spent: 5 * ada }, 95 * ada),
      vault_output(VaultDatum { ..d, spent: 5 * ada }, 2 * ada),
      pay_output(alice(), 5 * ada),
    ],
  }
  expect run(d, to_alice(5 * ada), tx)
}

test fail_two_vault_inputs_one_payment() fail {
  // Double satisfaction: two vault UTxOs spent, one payment.
  let d = base_datum()
  let second = Input {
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
  let tx = Transaction {
    ..spend_tx(5 * ada),
    inputs: [vault_input(d, 100 * ada), second],
  }
  expect run(d, to_alice(5 * ada), tx)
}

test fail_recipient_is_the_vault_itself() fail {
  // Even if someone put the vault address in the allowlist.
  let vault_leaf = leaf_of(vault_address())
  let d = VaultDatum {
    ..base_datum(),
    allowlist_root: merkle.node_hash(vault_leaf, leaf_of(bob())),
  }
  let tx = Transaction {
    ..spend_tx(1 * ada),
    inputs: [vault_input(d, 100 * ada)],
    outputs: [
      vault_output(VaultDatum { ..d, spent: 1 * ada }, 99 * ada),
      pay_output(vault_address(), 1 * ada),
    ],
  }
  expect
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
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(base_datum(), 100 * ada)],
    outputs: [pay_output(alice(), 100 * ada)],
    extra_signatories: [owner_key],
  }
  run(base_datum(), OwnerAction, tx)
}

test success_owner_can_act_while_paused() {
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(base_datum(), 100 * ada)],
    outputs: [pay_output(alice(), 100 * ada)],
    extra_signatories: [owner_key],
    reference_inputs: [mock_settings_input(True)],
  }
  run(base_datum(), OwnerAction, tx)
}

test fail_owner_action_without_owner_signature() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(base_datum(), 100 * ada)],
    outputs: [pay_output(alice(), 100 * ada)],
    extra_signatories: [agent_key],
  }
  expect run(base_datum(), OwnerAction, tx)
}

// ----------------------------------- fees ------------------------------------

/// Agent pays 5 ADA at 1%; `recorded` is the fee the new datum claims.
fn fee_spend(d: VaultDatum, recorded: Int) -> Bool {
  let tx = Transaction {
    ..spend_tx(5 * ada),
    inputs: [vault_input(d, 100 * ada)],
    outputs: [
      vault_output(
        VaultDatum { ..d, spent: 5 * ada, fees_due: recorded },
        95 * ada,
      ),
      pay_output(alice(), 5 * ada),
    ],
  }
  run_with(100, d, to_alice(5 * ada), tx)
}

test success_spend_records_fee() {
  fee_spend(base_datum(), 50_000)
}

test success_fee_adds_to_earlier_fees() {
  fee_spend(VaultDatum { ..base_datum(), fees_due: 2 * ada }, 2 * ada + 50_000)
}

test fail_spend_without_recording_fee() fail {
  expect fee_spend(base_datum(), 0)
}

test fail_spend_recording_too_little_fee() fail {
  expect fee_spend(base_datum(), 49_999)
}

test fail_spend_from_negative_fee_balance() fail {
  expect
    fee_spend(
      VaultDatum { ..base_datum(), fees_due: -100 * ada },
      -100 * ada + 50_000,
    )
}

fn owing() -> VaultDatum {
  VaultDatum { ..base_datum(), fees_due: 2 * ada }
}

fn collector() -> Address {
  address.from_verification_key(collector_key)
}

fn collect_tx(d: VaultDatum, left: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [vault_input(d, 100 * ada)],
    outputs: [vault_output(VaultDatum { ..d, fees_due: 0 }, left)],
    extra_signatories: [collector_key],
  }
}

test success_collect_fees() {
  run_with(100, owing(), CollectFees, collect_tx(owing(), 98 * ada))
}

test fail_collect_more_than_owed() fail {
  expect run_with(100, owing(), CollectFees, collect_tx(owing(), 97 * ada))
}

test fail_collect_below_minimum() fail {
  let d = VaultDatum { ..base_datum(), fees_due: 500_000 }
  expect run_with(100, d, CollectFees, collect_tx(d, 99_500_000))
}

test fail_collect_without_collector_signature() fail {
  let tx = Transaction {
    ..collect_tx(owing(), 98 * ada),
    extra_signatories: [agent_key, owner_key],
  }
  expect run_with(100, owing(), CollectFees, tx)
}

fn withdraw_tx(d: VaultDatum, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [vault_input(d, 100 * ada)],
    outputs,
    extra_signatories: [owner_key],
  }
}

test success_owner_withdraw_pays_fee() {
  let tx = withdraw_tx(
    owing(),
    [pay_output(alice(), 98 * ada), pay_output(collector(), 2 * ada)],
  )
  run_with(100, owing(), OwnerAction, tx)
}

test fail_owner_withdraw_without_paying_fee() fail {
  let tx = withdraw_tx(owing(), [pay_output(alice(), 100 * ada)])
  expect run_with(100, owing(), OwnerAction, tx)
}

test fail_owner_withdraw_underpaying_fee() fail {
  let tx = withdraw_tx(
    owing(),
    [pay_output(alice(), 99 * ada), pay_output(collector(), 1 * ada)],
  )
  expect run_with(100, owing(), OwnerAction, tx)
}

test success_owner_withdraw_small_fee_is_forgiven() {
  let d = VaultDatum { ..base_datum(), fees_due: 999_999 }
  run_with(
    100,
    d,
    OwnerAction,
    withdraw_tx(d, [pay_output(alice(), 100 * ada)]),
  )
}

test success_owner_update_carries_fee() {
  let tx = withdraw_tx(
    owing(),
    [vault_output(VaultDatum { ..owing(), daily_cap: 1 * ada }, 100 * ada)],
  )
  run_with(100, owing(), OwnerAction, tx)
}

test fail_owner_update_erases_fee() fail {
  let tx = withdraw_tx(
    owing(),
    [vault_output(VaultDatum { ..owing(), fees_due: 0 }, 100 * ada)],
  )
  expect run_with(100, owing(), OwnerAction, tx)
}

// ------------------------------- token vaults --------------------------------

const usd_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const usd_name = "tUSD"

const usd = 1_000_000

fn usd_datum() -> VaultDatum {
  VaultDatum { ..base_datum(), asset_policy: usd_policy, asset_name: usd_name }
}

fn coins(ada_part: Int, usd_part: Int) -> Assets {
  assets.merge(
    from_lovelace(ada_part),
    assets.from_asset(usd_policy, usd_name, usd_part),
  )
}

/// Agent pays 4 tUSD from a vault of 100 tUSD and 3 ADA. `left` is the new
/// vault value and `sent` is what the recipient gets.
fn usd_spend(left: Assets, sent: Assets) -> Bool {
  let d = usd_datum()
  let input = vault_input(d, 3 * ada)
  let output = vault_output(VaultDatum { ..d, spent: 4 * usd }, 3 * ada)
  let tx = Transaction {
    ..spend_tx(4 * usd),
    inputs: [
      Input {
        ..input,
        output: Output { ..input.output, value: coins(3 * ada, 100 * usd) },
      },
    ],
    outputs: [
      Output { ..output, value: left },
      Output { ..pay_output(alice(), 0), value: sent },
    ],
  }
  run(d, to_alice(4 * usd), tx)
}

test success_token_spend() {
  usd_spend(coins(3 * ada, 96 * usd), coins(2 * ada, 4 * usd))
}

test fail_token_spend_takes_too_much() fail {
  expect usd_spend(coins(3 * ada, 90 * usd), coins(2 * ada, 4 * usd))
}

test fail_token_spend_takes_vault_ada() fail {
  expect usd_spend(coins(1 * ada, 96 * usd), coins(2 * ada, 4 * usd))
}

test fail_token_recipient_paid_in_ada() fail {
  expect usd_spend(coins(3 * ada, 96 * usd), from_lovelace(10 * ada))
}

test fail_token_spend_adds_junk_token() fail {
  let junk = assets.from_asset(usd_policy, "junk", 1)
  expect
    usd_spend(
      assets.merge(coins(3 * ada, 96 * usd), junk),
      coins(2 * ada, 4 * usd),
    )
}

fn usd_owner_tx(d: VaultDatum, outputs: List<Output>) -> Transaction {
  Transaction {
    ..withdraw_tx(d, outputs),
    inputs: [
      Input {
        ..vault_input(d, 3 * ada),
        output: Output {
          ..vault_input(d, 3 * ada).output,
          value: coins(3 * ada, 100 * usd),
        },
      },
    ],
  }
}

fn usd_owing() -> VaultDatum {
  VaultDatum { ..usd_datum(), fees_due: 2 * usd }
}

test success_token_owner_pays_fee_in_token() {
  let fee = Output { ..pay_output(collector(), 0), value: coins(ada, 2 * usd) }
  run_with(100, usd_owing(), OwnerAction, usd_owner_tx(usd_owing(), [fee]))
}

test fail_token_owner_pays_fee_in_ada() fail {
  let fee = pay_output(collector(), 50 * ada)
  expect
    run_with(100, usd_owing(), OwnerAction, usd_owner_tx(usd_owing(), [fee]))
}

test fail_token_owner_switches_asset_to_shrink_debt() fail {
  let kept = vault_output(
    VaultDatum { ..usd_owing(), asset_policy: "", asset_name: "" },
    3 * ada,
  )
  expect
    run_with(100, usd_owing(), OwnerAction, usd_owner_tx(usd_owing(), [kept]))
}

test success_token_collect() {
  let d = usd_owing()
  let out = vault_output(VaultDatum { ..d, fees_due: 0 }, 3 * ada)
  let tx = Transaction {
    ..usd_owner_tx(d, [Output { ..out, value: coins(3 * ada, 98 * usd) }]),
    extra_signatories: [collector_key],
  }
  run_with(100, d, CollectFees, tx)
}

// Cross-check with off-chain/src/merkle.ts: these hex values are printed by
// off-chain/src/merkle.test.ts. If either side changes its hashing, this fails.
test leaf_matches_offchain() {
  leaf_of(alice()) == #"61a49d8678a62889bbcd4daf1b138c943bdb9f3bec88fccc689ead643a01d312"
}

test root_matches_offchain() {
  root() == #"a05e787d8048a02d3dbd00ffa902ffaa42ed199d729e4dfc2ff20b03554d21e1"
}
