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
                 institution_id (hash)
                        │ reference input                │ reference input
                        ▼                                ▼
 agent ──signs──►  spend from the smart wallet (contracts-library)
 operator ─signs─►   ├─ withdraw-0: compliance_gate        (this project)
                     │    not paused; an accredited operator signed AND was
                     │    paid the fee; above the threshold, a 32-byte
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
  GameChanger Wallet links.
- **Spec** ([`spec/compliance-accounts.md`](spec/compliance-accounts.md)):
  actors, assets, rules, transactions, invariants, threat model.

## Deployed on preprod

The account's full deployment is [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json).

| Item | Value |
|---|---|
| Account (smart wallet) address | [`addr_test1wrr59qy4sr2r7ry4gg0csg6v7a3aem6v7nhya6pyk6gxpdqa7seku`](https://preprod.cardanoscan.io/address/addr_test1wrr59qy4sr2r7ry4gg0csg6v7a3aem6v7nhya6pyk6gxpdqa7seku) |
| Account NFT policy id (smart wallet script hash) | [`c742809580d43f0c95421f88234cf763dcef4cf4ee4ee824b69060b4`](https://preprod.cardanoscan.io/tokenPolicy/c742809580d43f0c95421f88234cf763dcef4cf4ee4ee824b69060b4) |
| `compliance_gate` script hash (this project) | `ac21eee7598c0363a17ad649863599b1faac456c9588e8b84f8ebee1` |
| `lovelace_spending_limit` script hash (budget 50 ADA) | `1b94303103dae212fa72f3959a84b17a418c07917915c36c0112f8fe` |
| Compliance policy Settings policy id | [`1354cf0f447e4c86e652a0277e812e48a73170bc8664fb6834d88cf9`](https://preprod.cardanoscan.io/tokenPolicy/1354cf0f447e4c86e652a0277e812e48a73170bc8664fb6834d88cf9) |
| Wallet config Settings policy id | [`f44622ea19146574b8bc7c6443684e189802a662a449c153a4e97801`](https://preprod.cardanoscan.io/tokenPolicy/f44622ea19146574b8bc7c6443684e189802a662a449c153a4e97801) |
| Accredited operator key hash | `679425c8f0000d27dc80b522afc09a2095335057ee45d3a7f1554e1d` |
| Agent (only member) key hash | `416b7dd309442917deabd3774b9b8e3316e2beee68b6aedcd1a89b7d` |

Transactions:

| Step | Tx |
|---|---|
| Launch compliance policy Settings | [`99e109cb…7901`](https://preprod.cardanoscan.io/transaction/99e109cb684a39358a31ca8b3855a08f117bfb62e1a63b8a8e05aa02e43a7901) |
| Launch wallet config Settings | [`ed358ff2…fe7d`](https://preprod.cardanoscan.io/transaction/ed358ff2de57458644f3e25860830bb6f7d21ff1602f24f418c89251dbe5fe7d) |
| Mint the account, register both spender scripts | [`b9d28df4…bf80`](https://preprod.cardanoscan.io/transaction/b9d28df4d0dd68ea10cc8ffbaeaef78ef0f69005d6f7c4f52e850103f6a3bf80) |
| Deposit 200 ADA | [`0b83f9d0…8af3`](https://preprod.cardanoscan.io/transaction/0b83f9d01c9dbda5b320bfbec2aba113769d1e02453183f87560c4d875c68af3) |
| Agent pays 5 ADA, operator co-signs, 2 ADA fee | [`e01963a7…c0a8`](https://preprod.cardanoscan.io/transaction/e01963a7457f9677b82b030f6e669d4b24eeba4deb1f7fe84efb37aa2f69c0a8) |
| Agent pays 30 ADA with a Travel Rule commitment | [`4e8aff12…5ac6`](https://preprod.cardanoscan.io/transaction/4e8aff12808d6f7a41c87433933664353328a8bb6679d7e5e3a8fffd941b5ac6) |

Refused on preprod by script evaluation (no transaction can exist): 30 ADA
without a commitment, and 60 ADA over the 50 ADA budget.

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

## Security model

| Threat | What stops it |
|---|---|
| A compromised agent key drains the account | `lovelace_spending_limit` caps each payment, and every payment also needs an accredited operator's signature. The institution can pause the policy at any time. |
| A compromised or rogue operator steals funds | The operator is not a wallet member: its signature alone can never spend. It can only refuse service, and the institution can remove it from the policy. |
| An operator signs without being paid, or is paid without signing (fee bypass) | `compliance_gate` counts only an operator that both signs **and** receives the fee output. |
| Someone swaps the policy for a looser one | The policy is a Settings UTxO identified by its NFT, fixed in the gate's parameters. Changes need the institution's key and pass through propose → apply with a public delay. |
| A delegated script is removed or its marker rewritten | The library's `reference_withdraw` checks the spender's canonical marker on the wallet input and output. |
| Large payments without Travel Rule data | Above the threshold the gate requires a 32-byte inline-datum commitment on a non-wallet output. |

Known limits (see the spec): the gate checks that a commitment exists, not what
it commits to; that is the operator's off-chain duty, and its signature is the
attestation. The budget is per payment; the library's
`lovelace_spending_period_limit` can add a per-period budget. The demo
threshold is 20 ADA; a production policy would set the regulatory threshold.

## Privacy by design (LGPD / GDPR)

Only key hashes, the institution id **hash** (e.g. of its vLEI) and **salted**
Travel Rule commitments go on chain. The Travel Rule payload stays off chain
with the operator. The institution is the data controller; the operator acts
as its processor. Nothing on chain identifies a natural person.

## Prior work and what is new

DPO2U is an existing compliance company; the idea of a "compliance operator"
comes from its work on other chains. **All code in this repository was written
during the hackathon**, starting from the cardano-init scaffold in the first
commit. No code was imported from DPO2U's other projects. Cardano-specific
pieces come from IOG's contracts-library, used unchanged as dependencies.

Roadmap: per-period budgets, vLEI verification of the institution through the Cardano Foundation's Veridian,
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
└── docs/         Screenshots and the pitch (docs/pitch.pdf)
```

The contracts-library is pre-release and not audited; neither is this project.
Use on test networks only.
