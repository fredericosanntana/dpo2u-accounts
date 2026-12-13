use aiken/collection/list
use aiken/fuzz
use aiken/interval
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets
use cardano/certificate.{RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use compliance_gate
use compliance_policy.{CompliancePolicy, ComplianceSettings, Operator}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/smart_wallet/types.{WalletDatum} as wallet_types

// ------------------------------------------------------------------ fixtures

const gate = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const settings_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const operator = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const stranger = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const recipient = #"1111111111111111111111111111111111111111111111111111111111"

const wallet_token = "wallet"

const settings_token = "settings"

const fee = 1_000_000

const threshold = 1_000_000_000

const commitment =
  #"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

fn policy(paused: Bool) -> CompliancePolicy {
  CompliancePolicy {
    paused,
    operators: [Operator { key_hash: operator }],
    fee_lovelace: fee,
    travel_rule_threshold: threshold,
    institution_id: #"00",
    blocked: [],
  }
}

fn blocking(entries: List<ByteArray>) -> CompliancePolicy {
  CompliancePolicy { ..policy(False), blocked: entries }
}

fn settings_input(p: CompliancePolicy) -> Input {
  let current: Data = ComplianceSettings { policy: p }
  Input {
    output_reference: OutputReference { transaction_id: #"09", output_index: 0 },
    output: Output {
      address: from_script(settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_token, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn wallet_output(lovelace: Int, marker: Data) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: assets.from_lovelace(lovelace)
      |> assets.add(wallet_policy, wallet_token, 1),
    datum: InlineDatum(
      WalletDatum { spenders: [Pair(gate, marker)], depositors: [] },
    ),
    reference_script: None,
  }
}

fn wallet_input(lovelace: Int) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"01", output_index: 0 },
    output: wallet_output(lovelace, 0),
  }
}

fn pay(key: ByteArray, lovelace: Int, datum: Option<ByteArray>) -> Output {
  Output {
    address: Address {
      payment_credential: VerificationKey(key),
      stake_credential: None,
    },
    value: assets.from_lovelace(lovelace),
    datum: when datum is {
      Some(d) -> InlineDatum(d)
      None -> NoDatum
    },
    reference_script: None,
  }
}

/// A spend of `amount` from a 5 000 ADA wallet to `recipient`, paying `fee_paid`
/// to the operator, co-signed by `signers`.
fn spend_tx(
  p: CompliancePolicy,
  amount: Int,
  fee_paid: Int,
  signers: List<ByteArray>,
  datum: Option<ByteArray>,
) -> Transaction {
  let start = 5_000_000_000
  Transaction {
    ..placeholder,
    inputs: [wallet_input(start)],
    reference_inputs: [settings_input(p)],
    outputs: [
      wallet_output(start - amount - fee_paid, 0),
      pay(recipient, amount, datum),
      pay(operator, fee_paid, None),
    ],
    extra_signatories: signers,
    validity_range: interval.everything,
  }
}

fn withdraw(_op: ByteArray, tx: Transaction) -> Bool {
  compliance_gate.compliance_gate.withdraw(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    Void,
    Script(gate),
    tx,
  )
}

// ------------------------------------------------------------------ withdraw

test approves_small_payment_cosigned_by_operator() {
  withdraw(operator, spend_tx(policy(False), 50_000_000, fee, [operator], None))
}

test rejects_when_policy_paused() fail {
  withdraw(operator, spend_tx(policy(True), 50_000_000, fee, [operator], None))
}

test rejects_unaccredited_operator() fail {
  let tx = spend_tx(policy(False), 50_000_000, fee, [stranger], None)
  expect [w, r, _op_fee] = tx.outputs
  withdraw(
    stranger,
    Transaction { ..tx, outputs: [w, r, pay(stranger, fee, None)] },
  )
}

test rejects_operator_signing_but_fee_paid_elsewhere() fail {
  let tx = spend_tx(policy(False), 50_000_000, fee, [operator], None)
  expect [w, r, _op_fee] = tx.outputs
  withdraw(
    operator,
    Transaction { ..tx, outputs: [w, r, pay(stranger, fee, None)] },
  )
}

test rejects_without_operator_signature() fail {
  withdraw(operator, spend_tx(policy(False), 50_000_000, fee, [stranger], None))
}

test rejects_when_fee_too_low() fail {
  withdraw(
    operator,
    spend_tx(policy(False), 50_000_000, fee - 1, [operator], None),
  )
}

test rejects_payment_to_blocked_recipient() fail {
  withdraw(
    operator,
    spend_tx(blocking([recipient]), 50_000_000, fee, [operator], None),
  )
}

test approves_when_recipient_not_blocked() {
  withdraw(
    operator,
    spend_tx(blocking([stranger]), 50_000_000, fee, [operator], None),
  )
}

test rejects_blocked_recipient_hidden_in_extra_output() fail {
  let tx = spend_tx(blocking([stranger]), 50_000_000, fee, [operator], None)
  withdraw(
    operator,
    Transaction {
      ..tx,
      outputs: list.concat(tx.outputs, [pay(stranger, 1_000_000, None)]),
    },
  )
}

test rejects_large_payment_without_travel_rule() fail {
  withdraw(
    operator,
    spend_tx(policy(False), 2_000_000_000, fee, [operator], None),
  )
}

test approves_large_payment_with_travel_rule_commitment() {
  withdraw(
    operator,
    spend_tx(policy(False), 2_000_000_000, fee, [operator], Some(commitment)),
  )
}

test rejects_commitment_of_wrong_length() fail {
  withdraw(
    operator,
    spend_tx(policy(False), 2_000_000_000, fee, [operator], Some(#"0123")),
  )
}

test rejects_without_settings_reference() fail {
  let tx = spend_tx(policy(False), 50_000_000, fee, [operator], None)
  withdraw(operator, Transaction { ..tx, reference_inputs: [] })
}

test rejects_rewritten_marker() fail {
  let tx = spend_tx(policy(False), 50_000_000, fee, [operator], None)
  expect [_wallet, ..rest] = tx.outputs
  let forged = wallet_output(5_000_000_000 - 50_000_000 - fee, 1)
  withdraw(operator, Transaction { ..tx, outputs: [forged, ..rest] })
}

// ------------------------------------------------------------------ publish

test registers_with_canonical_marker() {
  compliance_gate.compliance_gate.publish(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    0,
    RegisterCredential { credential: Script(gate), deposit: Never },
    Transaction { ..placeholder, outputs: [wallet_output(10_000_000, 0)] },
  )
}

test rejects_registration_with_bad_marker() fail {
  compliance_gate.compliance_gate.publish(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    0,
    RegisterCredential { credential: Script(gate), deposit: Never },
    Transaction { ..placeholder, outputs: [wallet_output(10_000_000, 7)] },
  )
}

// ------------------------------------------------------------------ properties

/// Any fee below the policy fee is refused, whatever the amount.
test prop_underpaid_fee_always_rejected(
  underpaid via fuzz.int_between(0, 999_999),
) fail {
  withdraw(
    operator,
    spend_tx(policy(False), 10_000_000, underpaid, [operator], None),
  )
}

/// Any payment above the Travel Rule threshold without a commitment is refused.
test prop_over_threshold_needs_commitment(
  amount via fuzz.int_between(1_000_000_001, 4_000_000_000),
) fail {
  withdraw(operator, spend_tx(policy(False), amount, fee, [operator], None))
}

/// Any payment at or below the threshold, co-signed and paid, is approved.
test prop_under_threshold_approved(amount via fuzz.int_between(1, 999_000_000)) {
  withdraw(operator, spend_tx(policy(False), amount, fee, [operator], None))
}
