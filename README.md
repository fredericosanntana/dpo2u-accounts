# DPO2U Accounts

**Business smart accounts for institutions that put money in the hands of software.**

An institution gives an AI agent a Cardano account to pay with. The agent signs
payments; an accredited **compliance operator** co-signs and is paid a fee for
each approval; the institution's **compliance policy** lives on chain and the
validators enforce it. The operator can approve or refuse, but it can never
move funds.

Built for the **Cardano DevX Hackathon 2026** with
[cardano-init](https://github.com/input-output-hk/cardano-init) (first commit),
IOG's [contracts-library](https://github.com/input-output-hk/contracts-library)
(smart wallet, Settings, `lovelace_spending_limit`), Aiken, MeshJS and Yaci DevKit.

![Dashboard on preprod](docs/dashboard-preprod.png)

## Team

- **Frederico Santana**, founder of DPO2U (Brazil). Data protection officer, builder.

## The business

| | |
|---|---|
| **Who pays** | Institutions that let software spend: fintechs and payment companies running AI agents, treasuries paying suppliers automatically, DAOs with delegated spenders. They need to prove to auditors and regulators that every payment followed a policy. |
| **Revenue** | A protocol fee per approved payment, paid **on chain** to the operator that co-signed it (`fee_lovelace` in the policy; 2 ADA on the preprod demo). The validator refuses any spend that does not pay it. Premium tier: off-chain Travel Rule handling and audit reports for the institution. |
| **Why an operator market** | The policy lists several accredited operators. An institution can switch operators by changing its policy, so operators compete on price and service, and the protocol does not depend on DPO2U alone. |
| **The gap** | The hackathon's ecosystem audit scored Cardano's wallets at 50.0/100 and named "business smart accounts = smart wallet + Settings" as a missing product. Today a business on Cardano must choose between a multisig that needs a human on every payment and a hot key with no limits. DPO2U Accounts gives software a budget, a policy and a co-signer. |

## How it works

```
                 Settings UTxO (typed)            Settings UTxO
                 CompliancePolicy                 WalletConfig (M-of-N)
                 paused, operators, fee,          members = [agent key]
                 travel_rule_threshold,
                 institution_id (hash),
                 blocked (sanctions list)
                        │ reference input                │ reference input
                        ▼                                ▼
 agent ──signs──►  spend from the smart wallet (contracts-library)
 operator ─signs─►   ├─ withdraw-0: compliance_gate        (this project)
                     │    not paused; no output pays a blocked address; an
                     │    accredited operator signed AND was paid the fee;
                     │    above the threshold, a 32-byte
                     │    Travel Rule commitment is attached
                     └─ withdraw-0: lovelace_spending_limit (contracts-library)
                          outflow < the agent's budget per payment
```

- **On-chain** ([`on-chain/validators/compliance_gate.ak`](on-chain/validators/compliance_gate.ak),
  [`on-chain/lib/compliance_policy.ak`](on-chain/lib/compliance_policy.ak)): a
  delegated withdraw-0 **spender script** for the contracts-library smart wallet.
  It reads the policy from a Settings UTxO through the library's
  `get_settings_datum`, and uses the library's `withdrawal.reference_withdraw` /
  `reference_publish` so it registers and runs like the library's own spenders.
- **Off-chain** ([`off-chain/src/accounts.ts`](off-chain/src/accounts.ts)): MeshJS
  transaction builders for every step (launch policy, launch wallet config, mint
  the account, deposit, pay with operator co-signature, propose/apply policy
  changes), composed from `@contracts-library/meshjs` parts. A CLI drives them
  ([`off-chain/src/cli.ts`](off-chain/src/cli.ts)).
- **Frontend** ([`frontend/`](frontend/)): a live dashboard of the preprod account:
  balance, policy, a verdict simulator that runs the validator rules in the
  browser, recent transactions, CIP-30 deposits, and operator approvals through
  GameChanger Wallet links, a vLEI binding check, and the audit report rebuilt from the chain.
- **Spec** ([`spec/compliance-accounts.md`](spec/compliance-accounts.md)):
  actors, assets, rules, transactions, invariants, threat model.

## Deployed on preprod

The account's full deployment is [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json).

| Item | Value |
|---|---|
| Account (smart wallet) address | [`addr_test1wpcgcx5fczgnzrtj5xj68f0u9f7wj9ph2s8efvt3mrtamfqxynpkl`](https://preprod.cardanoscan.io/address/addr_test1wpcgcx5fczgnzrtj5xj68f0u9f7wj9ph2s8efvt3mrtamfqxynpkl) |
| Account NFT policy id (smart wallet script hash) | [`708c1a89c091310d72a1a5a3a5fc2a7ce91437540f94b171d8d7dda4`](https://preprod.cardanoscan.io/tokenPolicy/708c1a89c091310d72a1a5a3a5fc2a7ce91437540f94b171d8d7dda4) |
| `compliance_gate` script hash (this project) | `516fed55968a3d039c8478784801cd3740a170d96058b06b77f09d95` |
| `lovelace_spending_limit` script hash (budget 50 ADA) | `a352168420de59df4d80c795f95e30f2a5c3d50f9eed98cbe40607b9` |
| Compliance policy Settings policy id | [`725eabc2b6e3b6e3b5c86b53cbaca4d37b4dd2097384c916efe01c9f`](https://preprod.cardanoscan.io/tokenPolicy/725eabc2b6e3b6e3b5c86b53cbaca4d37b4dd2097384c916efe01c9f) |
| Wallet config Settings policy id | [`b46a8f1a2efba4788fe400fc8534ca2e33dd4fb5c4e366626f6c7d6d`](https://preprod.cardanoscan.io/tokenPolicy/b46a8f1a2efba4788fe400fc8534ca2e33dd4fb5c4e366626f6c7d6d) |
| Accredited operator key hash | `679425c8f0000d27dc80b522afc09a2095335057ee45d3a7f1554e1d` |
| Agent (only member) key hash | `416b7dd309442917deabd3774b9b8e3316e2beee68b6aedcd1a89b7d` |
| `institution_id` (vLEI binding, demo LEI) | `df5894fa2624c45fa3466b7ed22c33e093f6652eb1512fce8feef508875ef31f` |
| Blocked (demo sanctioned) payment credential | `f9d0278b31587a84a3246d19cc267de7f7e6ea78c5cc9880d20aa5f2` |

Transactions:

| Step | Tx |
|---|---|
| Launch compliance policy Settings | [`9cbbc166…a54d`](https://preprod.cardanoscan.io/transaction/9cbbc166af19cefe051e9d56c652dcb2f911bd565eee1eebca7e821ced03a54d) |
| Launch wallet config Settings | [`63416596…ff94`](https://preprod.cardanoscan.io/transaction/63416596df107495ae2b2d2eacf62afe88fcbcf5530f3b21c4ca249f6ba7ff94) |
| Mint the account, register both spender scripts | [`13dcc309…8d47`](https://preprod.cardanoscan.io/transaction/13dcc30972f1892d62e3481f3c14fb213ce5b8d80d1a3c79b0a4b4f91c668d47) |
| Deposit 200 ADA | [`d67f7d2b…4758`](https://preprod.cardanoscan.io/transaction/d67f7d2bb26797fde80aa6654bfe95c7ad8efdca228501ec89b51fafbfdc4758) |
| Agent pays 5 ADA, operator co-signs, 2 ADA fee | [`6cbee11d…c18c`](https://preprod.cardanoscan.io/transaction/6cbee11d58c5bbc82ca937e0feaafd601cafe9b01dd701027af1d6373ecfc18c) |
| Agent pays 30 ADA with a Travel Rule commitment | [`956f2231…a67e`](https://preprod.cardanoscan.io/transaction/956f223151799b7293c5e8f25edb098952f1bcf2460b99e4af0b384fee29a67e) |
| Institution proposes blocking a sanctioned address | [`6f93dcbb…3c7a`](https://preprod.cardanoscan.io/transaction/6f93dcbb04a089dc65b0344ef20f292da5526f3f547e332dadddd91ae1653c7a) |
| Institution binds its policy to its (demo) vLEI | [`d256e429…a9c0`](https://preprod.cardanoscan.io/transaction/d256e429006d781bd8b2400ac533908dd3a680442bee5e09e9f017643255a9c0) / [`d01ce164…5aa6`](https://preprod.cardanoscan.io/transaction/d01ce16479cc2c614ea18046c8c70e9530e0c022244fe0c8aa3aeb7598545aa6) |
| Institution applies the new policy | [`99c583d2…3f9b`](https://preprod.cardanoscan.io/transaction/99c583d2c9e764efaf09cf163e7827046de85ba1539974a7a0fbf2913e353f9b) |

Refused on preprod by script evaluation (no transaction can exist): 5 ADA to
the blocked address, 30 ADA without a commitment, and 60 ADA over the 50 ADA
budget.

The first deployment (before the block list existed) is kept in
[`off-chain/deployments/preprod-v1.json`](off-chain/deployments/preprod-v1.json).

## Run it

Requirements: [just](https://just.systems), Node 22+, [Aiken](https://aiken-lang.org) v1.1.x,
and for the devnet tests [Yaci DevKit](https://devkit.yaci.xyz) (`npm i -g @bloxbean/yaci-devkit`).

```bash
just build        # Aiken blueprint, then the off-chain library
just test         # Aiken unit + property tests, off-chain unit tests,
                  # and the devnet end-to-end test (spins Yaci up and down)
just frontend     # preprod dashboard on http://localhost:5173
```

`just frontend` needs a provider key. Copy `frontend/.env.example` to
`frontend/.env` and set a [Demeter](https://demeter.run) port (Blockfrost on
preprod: `VITE_DEMETER_URL` + `VITE_DEMETER_API_KEY`) or a Blockfrost project
id (`VITE_BLOCKFROST_PROJECT_ID`). The first run creates `frontend/.env` from
the example for you.

Hosted copy (same build, branch `gh-pages`):
https://fredericosanntana.github.io/dpo2u-accounts/ . It ships no key: paste a
Blockfrost preprod project id or a Demeter key, which stays in your browser's
localStorage.

### What the tests cover

- **Aiken** ([`compliance_gate.test.ak`](on-chain/validators/compliance_gate.test.ak)):
  13 unit tests (approve, paused, unaccredited operator, operator signs but fee
  paid elsewhere, no signature, fee too low, large payment with and without a
  commitment, wrong commitment length, no Settings reference, rewritten marker,
  registration) and 3 property tests (an underpaid fee is always refused; above
  the threshold a commitment is always needed; below it the payment is approved).
- **Off-chain unit** ([`accounts.test.ts`](off-chain/src/accounts.test.ts)):
  datum encoding round trips, the precheck, script derivation.
- **Devnet e2e** ([`accounts.integration.test.ts`](off-chain/src/accounts.integration.test.ts)):
  the institution launches policy and wallet config, mints and funds the
  account; the agent pays 5 ADA (approved), then is refused for an unaccredited
  operator, for 30 ADA without a commitment, and for 60 ADA over budget; 30 ADA
  with a commitment is approved; after the institution pauses the policy, every
  payment is refused.

### Deploy your own account

```bash
cp off-chain/.env.example off-chain/.env.local   # 3 test mnemonics + provider key
# CARDANO_NETWORK=preprod in .env
just -f off-chain/Justfile deploy 50              # policy + wallet config + account
just -f off-chain/Justfile pay <address> 5        # agent pays, operator co-signs
just -f off-chain/Justfile pay <address> 30 --travel-rule
just -f off-chain/Justfile block <address>      # institution adds it to the block list
just -f off-chain/Justfile unblock <address>
just -f off-chain/Justfile pause                  # institution stops all spending
just -f off-chain/Justfile status
```

### Operator approval from a GameChanger link

The operator does not need a browser extension or a server. The agent
half-signs the payment and gets a [GameChanger Wallet](https://gamechanger.finance)
link; the operator opens it, the wallet adds the operator signature and submits.

```bash
just -f off-chain/Justfile add-operator <gamechanger-address>   # institution accredits it
just -f off-chain/Justfile pay <address> 5 --gamechanger <gamechanger-address>
# -> off-chain/pending/<tx>.json and a link; the dashboard lists it with an
#    "Approve in GameChanger" button, or paste any half-signed CBOR there
```

The link carries a GCScript (`signTxs` on the half-signed transaction, then
`submitTxs`). The half-sign then co-sign path is covered on the devnet with a
second wallet standing in for GameChanger.

With a local devnet (`just -f devnet/Justfile dev`), the same commands run on
it and the institution is funded from the faucet.

## Audit report from the chain

```bash
just -f off-chain/Justfile audit    # writes off-chain/audit/<network>-report.md and .json
```

It rebuilds the account's history from the chain alone: every payment (each
one passed `compliance_gate`), the operator fee paid, and whether a Travel Rule
commitment was attached, plus the policy in force. This is the evidence an
institution hands its auditor, and the base of the operator's premium tier.
The current preprod report: [`off-chain/audit/preprod-report.md`](off-chain/audit/preprod-report.md).

## Institution identity (vLEI)

The policy's `institution_id` binds the account to the institution's
vLEI (GLEIF's verifiable LEI):
`sha256("dpo2u/vlei/v1|" + LEI + "|" + vLEI credential SAID)`. Only the hash is
on chain. A counterparty or auditor who is shown the LEI and the credential can
recompute it:

```bash
just -f off-chain/Justfile link-vlei <LEI> <credential-SAID>     # institution (propose + apply)
just -f off-chain/Justfile verify-vlei <LEI> <credential-SAID>   # anyone: MATCH / NO MATCH
```

The dashboard has the same check ("Verify vLEI binding" under the policy). The
preprod demo uses a **fictitious** LEI with valid ISO 17442 check digits
(`984500DPO2UDEMO00115`) and a demo credential SAID
(`EGiXnju0kekmbxefvkgd6lqyk0DcE4Tl6zdj67V_7Xlg`). What this proves: the account
is bound to that LEI and credential. What it does not prove on its own: that the
credential is valid; that check (KERI signatures, issuer chain up to GLEIF) runs
off chain, and doing it through the Cardano Foundation's Veridian is on the
roadmap.

## Security model

See also [`SECURITY.md`](SECURITY.md): every on-chain check mapped to the tests that prove it.

| Threat | What stops it |
|---|---|
| A compromised agent key drains the account | `lovelace_spending_limit` caps each payment, and every payment also needs an accredited operator's signature. The institution can pause the policy at any time. |
| A compromised or rogue operator steals funds | The operator is not a wallet member: its signature alone can never spend. It can only refuse service, and the institution can remove it from the policy. |
| An operator signs without being paid, or is paid without signing (fee bypass) | `compliance_gate` counts only an operator that both signs **and** receives the fee output. |
| Someone swaps the policy for a looser one | The policy is a Settings UTxO identified by its NFT, fixed in the gate's parameters. Changes need the institution's key and pass through propose → apply with a public delay. |
| A delegated script is removed or its marker rewritten | The library's `reference_withdraw` checks the spender's canonical marker on the wallet input and output. |
| A payment to a sanctioned address | The institution lists its payment credential in the policy's `blocked` list; the gate refuses any transaction with an output to it, even hidden in an extra output. |
| Large payments without Travel Rule data | Above the threshold the gate requires a 32-byte inline-datum commitment on a non-wallet output. |

Known limits (see the spec): the gate checks that a commitment exists, not what
it commits to; that is the operator's off-chain duty, and its signature is the
attestation. The budget is per payment; the library's
`lovelace_spending_period_limit` can add a per-period budget. The demo
threshold is 20 ADA; a production policy would set the regulatory threshold.

## Privacy by design (LGPD / GDPR)

Only key hashes, the institution id **hash** (e.g. of its vLEI), public
sanctioned addresses on the block list and **salted** Travel Rule commitments
go on chain. The Travel Rule payload stays off chain
with the operator. The institution is the data controller; the operator acts
as its processor. Nothing on chain identifies a natural person.

## Prior work and what is new

DPO2U is an existing compliance company; the idea of a "compliance operator"
comes from its work on other chains. **All code in this repository was written
during the hackathon**, starting from the cardano-init scaffold in the first
commit. No code was imported from DPO2U's other projects. Cardano-specific
pieces come from IOG's contracts-library, used unchanged as dependencies.

Roadmap: per-period budgets, full vLEI credential verification (KERI/ACDC) through the Cardano Foundation's Veridian,
and signed verdicts from privacy-preserving compliance checks.

## Repository layout

```
dpo2u-accounts/
├── on-chain/     Aiken: compliance_gate + compliance_policy (blueprint producer)
├── off-chain/    MeshJS: library, CLI, unit + devnet e2e tests, deployments/
├── frontend/     Vite + React + MeshJS dashboard (just frontend)
├── devnet/       Yaci DevKit lifecycle for just test
├── blueprint/    CIP-57 plutus.json (build output)
├── spec/         Protocol specification
└── docs/         Screenshots and the pitch (DPO2U-Accounts-pitch.pdf)
```

The contracts-library is pre-release and not audited; neither is this project.
Use on test networks only.
