# Security

DPO2U Accounts is a hackathon build on **Cardano preprod**. It is not audited,
and neither is the pre-release IOG contracts-library it depends on. Do not use
it with real funds.

## What the scripts enforce

Every spend from a DPO2U account must pass, on-chain:

| Check | Where | Tests |
|---|---|---|
| M-of-N wallet members sign | contracts-library smart wallet | library |
| Per-spend budget (operator fee included) | contracts-library `lovelace_spending_limit` | devnet e2e: 60 ADA over a 50 ADA budget refused |
| Policy not paused | `compliance_gate` rule 2 | `rejects_when_policy_paused`, e2e pause step |
| An accredited operator signed **and** was paid the fee | `compliance_gate` rule 3 | `rejects_unaccredited_operator`, `rejects_operator_signing_but_fee_paid_elsewhere`, `rejects_without_operator_signature`, `rejects_when_fee_too_low`, `prop_underpaid_fee_always_rejected` |
| No output pays a blocked (sanctioned) credential | `compliance_gate` rule 4 | `rejects_payment_to_blocked_recipient`, `rejects_blocked_recipient_hidden_in_extra_output`, `approves_when_recipient_not_blocked`, e2e block step |
| Travel Rule commitment above the threshold | `compliance_gate` rule 5 | `rejects_large_payment_without_travel_rule`, `rejects_commitment_of_wrong_length`, `prop_over_threshold_needs_commitment` |
| Policy read from the real Settings UTxO | `compliance_gate` (Settings NFT as reference input) | `rejects_without_settings_reference` |
| Gate registered with the canonical marker | library `reference_publish` / `reference_withdraw` | `registers_with_canonical_marker`, `rejects_registration_with_bad_marker`, `rejects_rewritten_marker` |

Full rules, invariants and the threat model: [`spec/compliance-accounts.md`](spec/compliance-accounts.md).

## Trust assumptions

- **Operator:** can approve or refuse, never spend (it is not a wallet member).
  A stolen operator key alone moves nothing. The institution removes it, or
  pauses the policy.
- **Institution (Settings admin):** can change the policy, but only through
  Settings `propose` then `apply`, so every change is public before it takes
  effect (set a non-zero apply delay in production; the demo uses 0).
- **Off-chain checks:** the gate proves a Travel Rule commitment is present,
  not that it matches the payload. The operator and the counterparty's VASP
  check that. Screening of addresses not yet on the block list is also off-chain.

## Data protection

No personal data goes on-chain: key hashes, the hash of the institution's
identifier, public sanctioned addresses and salted Travel Rule commitments
only. The Travel Rule payload stays off-chain with the operator (processor
under LGPD/GDPR); deleting it and its salt makes the commitment unlinkable.

## Keys in this repository

None. Test mnemonics and the provider key live in `off-chain/.env.local` and
`frontend/.env`, both gitignored; `.env.example` files show the shape only.

## Reporting

Please report issues privately to contato@dpo2u.com.
