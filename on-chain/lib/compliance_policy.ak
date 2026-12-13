//// The compliance policy a business account obeys, stored in a contracts-library
//// Settings UTxO (its datum's `current` field) and read as a reference input.
//// Changing it goes through Settings' propose -> apply delay, so every policy
//// change is public and time-locked before it takes effect.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

/// One accredited compliance operator: the key that co-signs approved payments
/// and receives the per-payment protocol fee.
pub type Operator {
  key_hash: VerificationKeyHash,
}

/// The policy itself.
///
/// - `paused`: emergency stop; while `True` no payment leaves any account bound
///   to this policy (deposits still work).
/// - `operators`: accredited operators. The account owner chooses one per
///   payment; a removed operator can no longer approve anything.
/// - `fee_lovelace`: protocol fee every approved payment pays to the operator.
/// - `travel_rule_threshold`: net outflow (lovelace) above which the payment
///   must carry a 32-byte Travel Rule commitment as an inline datum.
/// - `institution_id`: hash of the institution's identifier (e.g. its vLEI).
///   Only a hash is stored: no personal data goes on-chain.
/// - `blocked`: payment credential hashes (28 bytes) the account must never
///   pay, e.g. addresses on a public sanctions list. Only entries that are
///   already public chain addresses belong here, never customer data.
pub type CompliancePolicy {
  paused: Bool,
  operators: List<Operator>,
  fee_lovelace: Int,
  travel_rule_threshold: Int,
  institution_id: ByteArray,
  blocked: List<ByteArray>,
}

/// Single-field wrapper: the shape the library's `settings_typed` validator
/// requires for the Settings datum's `current` value (`Constr(0, [_])`).
pub type ComplianceSettings {
  policy: CompliancePolicy,
}

/// Read the policy from the reference input holding the Settings NFT. The
/// policy id and token name must come from validator parameters.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> CompliancePolicy {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ComplianceSettings = datum.current
  settings.policy
}

/// Whether `key` is an accredited operator under `policy`.
pub fn is_operator(policy: CompliancePolicy, key: VerificationKeyHash) -> Bool {
  list.any(policy.operators, fn(op) { op.key_hash == key })
}
