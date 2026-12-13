# DPO2U Accounts: business smart accounts with a compliance operator

## Overview

A business (an institution, a fintech, a DAO treasury) holds funds in a
**smart account**: the contracts-library smart wallet. Its members spend through
the wallet's M-of-N floor, and every spend must also pass the delegated
**spender scripts** listed in the wallet datum.

This project adds one new spender script, `compliance_gate`, and composes it
with the library's `lovelace_spending_limit`:

- `lovelace_spending_limit` (library, unchanged) caps what a single spend can
  take out, e.g. the budget given to an AI agent that pays on the business's
  behalf.
- `compliance_gate` (new) only approves a spend that an **accredited compliance
  operator** has co-signed under the business's **compliance policy**, that pays
  the operator's protocol fee, and that carries a Travel Rule commitment when
  it moves more than the policy threshold.

The policy lives in a contracts-library **Settings** UTxO. Changing it takes a
`propose` followed by an `apply` after a delay, so every policy change is public
and time-locked.

The operator decides and signs; it never holds funds and cannot move them on
its own, because the wallet members still have to sign every spend.

## Actors

| Actor | Role |
|---|---|
| Business (admin) | Owns the wallet and its policy Settings. Chooses the operators it accepts. Data controller under LGPD/GDPR. |
| Members | Keys in the wallet's M-of-N floor (people, or an AI agent's key). |
| Compliance operator | Checks each payment off-chain (counterparty verified, limits, Travel Rule) and co-signs it. Receives the protocol fee. Data processor. DPO2U is the first operator. |
| Counterparty | Receives a payment. |

## Assets

- **Wallet NFT** (library): identifies the wallet UTxO.
- **Wallet Settings NFT** (library): the M-of-N `WalletConfig` (`members`,
  `threshold`).
- **Policy Settings NFT** (library `settings_typed`): the `CompliancePolicy`.

## The compliance policy

Stored as `ComplianceSettings { policy: CompliancePolicy }` in the policy
Settings datum's `current` field.

| Field | Type | Meaning |
|---|---|---|
| `paused` | Bool | Emergency stop: no spend is approved while `True`. Deposits are unaffected. |
| `operators` | List<Operator { key_hash }> | Accredited operators. Removing one revokes its power at once (after the apply delay). |
| `fee_lovelace` | Int | Protocol fee each approved spend pays to the co-signing operator. |
| `travel_rule_threshold` | Int | Net outflow (lovelace) above which a Travel Rule commitment is required. |
| `institution_id` | ByteArray | Hash of the business's identifier. With vLEI: `sha256("dpo2u/vlei/v1|" + LEI + "|" + credential SAID)`, so anyone holding the LEI and the vLEI credential's SAID can check the binding; the credential itself is verified off-chain (KERI/ACDC). Never the identifier itself. |
| `blocked` | List<ByteArray> | Payment credential hashes (key or script, 28 bytes) the account must never pay, e.g. addresses on a public sanctions list. Only public chain addresses, never customer data. |

## Validator: `compliance_gate` (withdraw-0 spender)

**Parameters:** `wallet` (the wallet's script credential), `wallet_token_name`,
`settings_policy`, `settings_token_name` (the policy Settings instance).

**Wallet datum entry:** the stateless marker `0` (the library's canonical value).

**Redeemer:** none (any `Data`; the library invokes spender scripts with unit).
The approving operator is identified by its signature and its fee output.

**`publish`:** the library's `reference_publish` for a stateless spender:
registration requires the marker `0` in the wallet output; unregistration only
when the script leaves the wallet.

**`withdraw`** approves only when all hold:

1. The marker is `0` on both the wallet input and output (library
   `reference_withdraw`).
2. The policy Settings UTxO is a reference input, and `paused` is `False`.
3. Some operator in `policy.operators` both signed the transaction
   (`extra_signatories`) and is paid at least `fee_lovelace` in an output to
   its key address. An operator that signs but is not paid, or is paid but did
   not sign, does not count.
4. No output of the transaction pays a payment credential listed in
   `policy.blocked` (key or script hash). An empty list skips the check.
5. Net outflow (wallet inputs minus wallet outputs, lovelace) is at most
   `travel_rule_threshold`, **or** some output that does not return to the
   wallet carries a 32-byte inline datum: the Travel Rule commitment. The off-chain
   code puts it on the operator's fee output.

## Transactions

- **Launch policy**: library Settings `launch` with the initial policy.
- **Change policy**: Settings `propose`, then `apply` after the delay.
- **Bind vLEI identity**: a policy change that sets `institution_id` to the
  vLEI binding hash above (`link-vlei`); `verify-vlei` recomputes it from the
  LEI and SAID and compares it with the chain.
- **Create account**: library `walletMint` with
  `spenders = [compliance_gate: 0, lovelace_spending_limit: 0]`; both scripts
  are registered in the same transaction.
- **Deposit**: library `walletDeposit`.
- **Pay**: library `walletSpend` with both spender scripts invoked as
  withdraw-0, plus the operator fee output and the operator's signature.

## Invariants

- No value leaves a wallet without (a) the M-of-N floor, (b) an accredited
  operator's signature under the current policy, and (c) every other delegated
  spender script.
- The operator alone can never move funds: it is not a wallet member.
- A paused policy stops every spend of every wallet bound to it.
- An operator removed from the policy cannot approve anything after the apply.
- Above the threshold, a payment cannot leave without a Travel Rule commitment.
- No output of a spend can pay a blocked credential, whatever the amount and
  whoever co-signs.
- No personal data is written on-chain: only key hashes, the institution hash,
  the block list (public chain addresses only) and Travel Rule commitments.

## Data protection (LGPD / GDPR)

- The business is the controller; the operator is a processor under contract.
- The Travel Rule payload (originator and beneficiary data) stays off-chain,
  encrypted. Only `H(salt, payload)` goes on-chain, with a fresh salt per
  payment, so commitments of the same person cannot be linked to each other.
- Erasure: the operator deletes the payload and the salt; the commitment that
  remains cannot be reversed.

## Threat model

| Threat | Mitigation |
|---|---|
| Operator key stolen | It still cannot spend (not a member). The business removes it from the policy, or pauses the policy. |
| Operator goes rogue and refuses to sign | Liveness only: the business proposes another operator. Funds stay safe. |
| Replay of an operator approval | The approval is a signature over this exact transaction, so it cannot be reused. |
| Spend skips the gate | The wallet requires every `spenders` entry to be invoked on every spend (library). |
| Fee bypass | Rule 3 checks the fee output of the signing operator on-chain. |
| Travel Rule bypass by splitting into many small spends | Out of scope on-chain: the operator aggregates per counterparty off-chain before co-signing. The library's period limit can cap the total. |
| Payment to a sanctioned address | Rule 4: the institution lists its payment credential in `blocked` (propose + apply); every output is checked, so it cannot hide in an extra output. |
| Sanctioned party behind a fresh address | Out of scope on-chain: off-chain screening by the operator before co-signing; the block list holds known public addresses. |
| Policy changed in a rush | Settings apply delay makes every change public before it takes effect. |
| Admin replaces the gate | `UpdatePermissions` is admin-only and visible on-chain. |

## Known limits

- The commitment check proves a commitment is present, not that it matches the
  real payload: that is checked by the operator and the counterparty's VASP.
- The contracts-library is pre-release and not audited.
