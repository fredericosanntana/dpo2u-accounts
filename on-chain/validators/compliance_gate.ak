//// `compliance_gate`: a delegated withdraw-0 *spender* script for the
//// contracts-library smart wallet. Plugged into a wallet's `spenders` map, it
//// runs on every `Spend` and only approves when an accredited compliance
//// operator has co-signed the payment under the current policy.
////
//// The operator decides and signs; it never holds or moves funds. The wallet's
//// own M-of-N floor still has to sign every spend.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, lovelace_of}
use cardano/certificate.{Certificate}
use cardano/transaction.{InlineDatum, Output, Transaction}
use compliance_policy.{CompliancePolicy}
use contracts_library/smart_wallet/withdrawal

/// Net lovelace leaving the wallet: wallet inputs minus wallet outputs.
pub fn net_outflow(self: Transaction, wallet: Credential) -> Int {
  let at_wallet = fn(o: Output) { o.address.payment_credential == wallet }
  let ins = list.foldl(
    self.inputs,
    0,
    fn(i, acc) {
      if at_wallet(i.output) {
        acc + lovelace_of(i.output.value)
      } else {
        acc
      }
    },
  )
  let outs = list.foldl(
    self.outputs,
    0,
    fn(o, acc) {
      if at_wallet(o) {
        acc + lovelace_of(o.value)
      } else {
        acc
      }
    },
  )
  ins - outs
}

/// The operator is paid at least the policy fee in one output.
pub fn fee_paid(
  self: Transaction,
  operator: VerificationKeyHash,
  fee: Int,
) -> Bool {
  list.any(
    self.outputs,
    fn(o) {
      o.address.payment_credential == VerificationKey(operator) && lovelace_of(
        o.value,
      ) >= fee
    },
  )
}

/// Some output that does not go back to the wallet carries a 32-byte inline
/// datum: the Travel Rule commitment (hash of the encrypted originator and
/// beneficiary payload, kept off-chain).
pub fn carries_travel_rule_commitment(
  self: Transaction,
  wallet: Credential,
) -> Bool {
  list.any(
    self.outputs,
    fn(o) {
      if o.address.payment_credential == wallet {
        False
      } else {
        when o.datum is {
          InlineDatum(d) ->
            if d is commitment: ByteArray {
              bytearray.length(commitment) == 32
            } else {
              False
            }
          _ -> False
        }
      }
    },
  )
}

/// The hash inside a payment credential, key or script alike.
pub fn credential_hash(c: Credential) -> ByteArray {
  when c is {
    VerificationKey(h) -> h
    Script(h) -> h
  }
}

/// No output pays a blocked (e.g. sanctioned) payment credential.
pub fn pays_no_blocked(self: Transaction, blocked: List<ByteArray>) -> Bool {
  when blocked is {
    [] -> True
    _ ->
      list.all(
        self.outputs,
        fn(o) {
          !list.has(blocked, credential_hash(o.address.payment_credential))
        },
      )
  }
}

/// The full rule, separated from the validator so tests can call it directly.
///
/// The approving operator is any accredited operator that signed the
/// transaction and was paid the fee. The script takes no redeemer, so it is
/// invoked exactly like the library's reference spender scripts.
pub fn approved(
  self: Transaction,
  wallet: Credential,
  policy: CompliancePolicy,
) -> Bool {
  and {
    !policy.paused,
    list.any(
      policy.operators,
      fn(op) {
        list.has(self.extra_signatories, op.key_hash) && fee_paid(
          self,
          op.key_hash,
          policy.fee_lovelace,
        )
      },
    ),
    pays_no_blocked(self, policy.blocked),
    or {
      net_outflow(self, wallet) <= policy.travel_rule_threshold,
      carries_travel_rule_commitment(self, wallet),
    },
  }
}

validator compliance_gate(
  wallet: Credential,
  wallet_token_name: AssetName,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      withdrawal.stateless_data_valid,
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    let policy = compliance_policy.read(
      self,
      settings_policy,
      settings_token_name,
    )
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(t) { approved(t, wallet, policy) },
    )
  }

  else(_) {
    fail
  }
}
