import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import {
  applyParamsToScript,
  type Asset,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  mConStr0,
  mConStr1,
  networkConfig,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  lovelaceSpendingLimitScript,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  settingsTypedScript,
  smartWalletScript,
  smartWalletScriptAddress,
  type WalletDatum,
  walletConfigToData,
  walletDepositParts,
  walletMintParts,
  walletSpendParts,
} from "@contracts-library/meshjs";

import { bundledBlueprint, type ChainProvider, findValidator } from "./blueprint.js";

// DPO2U Accounts: business smart accounts with a compliance operator.
//
// An account is a contracts-library smart wallet (M-of-N members read from a
// wallet-config Settings UTxO) with two delegated spender scripts:
//
//   • lovelace_spending_limit (library): the per-transaction budget the
//     institution gives its software agent;
//   • compliance_gate (this project, ../on-chain): every spend needs an
//     accredited operator's signature AND the operator's fee output; above the
//     Travel Rule threshold it also needs a 32-byte commitment inline datum.
//
// The gate reads its policy from a second Settings UTxO (typed fork) owned by
// the institution: paused flag, accredited operator keys, fee, threshold and
// the institution's identifier hash. The operator is not a wallet member, so
// it can approve or refuse a payment but never move funds.
//
// No personal data goes on chain: the institution id is a hash and the Travel
// Rule payload stays off chain, committed to by a salted 32-byte hash.
//
// Like ./contract.ts, this module has no Node-only dependencies.

/**
 * How long a propose transaction stays valid. It must outlast block production
 * (about 20 s on public networks) plus submission; apply waits for it to end.
 */
export const PROPOSE_TTL_MS = 180_000;

/** The chain's "now": the latest block's time (POSIX ms). */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  try {
    const block = await fetcher.get("blocks/latest"); // Blockfrost-style APIs
    if (Number.isFinite(Number(block?.time))) return Number(block.time) * 1000;
  } catch {
    // not a Blockfrost-style API
  }
  const tip = await fetcher.get("tip"); // Koios
  return Number((Array.isArray(tip) ? tip[0] : tip).block_time) * 1000;
}

export const ACCOUNT_TOKEN_NAME = "44504f3255"; // hex "DPO2U"

/** The compliance policy the gate reads (mirrors `compliance_policy.ak`). */
export type CompliancePolicy = {
  paused: boolean;
  /** Payment key hashes of accredited operators. */
  operators: string[];
  /** Lovelace each approved spend pays the approving operator. */
  feeLovelace: bigint;
  /** Net outflow (lovelace) above which a Travel Rule commitment is required. */
  travelRuleThreshold: bigint;
  /** Hash of the institution's identifier (e.g. a vLEI); never the raw id. */
  institutionId: string;
  /** Payment credential hashes the account must never pay (public sanctions entries). */
  blocked: string[];
};

const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));

/** `ComplianceSettings { policy: CompliancePolicy { .. } }` as Plutus data. */
export function complianceSettingsData(p: CompliancePolicy): Data {
  return mConStr0([
    mConStr0([
      bool(p.paused),
      p.operators.map((k) => mConStr0([k])),
      p.feeLovelace,
      p.travelRuleThreshold,
      p.institutionId,
      p.blocked,
    ]),
  ]);
}

type PJ = {
  constructor?: number | bigint;
  fields?: PJ[];
  int?: number | bigint;
  bytes?: string;
  list?: PJ[];
};
const ix = (v: PJ | undefined) =>
  typeof v?.constructor === "number" || typeof v?.constructor === "bigint"
    ? Number(v.constructor)
    : null;

function decodePolicy(v: PJ | undefined): CompliancePolicy {
  const inner = v?.fields?.[0];
  const f = inner?.fields ?? [];
  if (ix(v) !== 0 || ix(inner) !== 0 || f.length !== 6) {
    throw new Error("Settings value is not a ComplianceSettings record");
  }
  return {
    paused: ix(f[0]) === 1,
    operators: (f[1]?.list ?? []).map((o) => o.fields?.[0]?.bytes ?? ""),
    feeLovelace: BigInt(f[2]?.int ?? 0),
    travelRuleThreshold: BigInt(f[3]?.int ?? 0),
    institutionId: f[4]?.bytes ?? "",
    blocked: (f[5]?.list ?? []).map((b) => b.bytes ?? ""),
  };
}

export type PolicyState = {
  policy: CompliancePolicy;
  pending: { policy: CompliancePolicy; applyAfter: number } | null;
};

/** Decode the compliance policy Settings UTxO's inline datum. */
export function decodePolicySettings(datumCbor: string): {
  state: PolicyState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PJ>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const policy = decodePolicy(current);
  const nextValue = ix(next) === 0 ? next?.fields?.[0] : undefined;
  const applyAt = ix(nextApply) === 0 ? nextApply?.fields?.[0]?.int : undefined;
  const pending =
    nextValue && applyAt !== undefined
      ? { policy: decodePolicy(nextValue), applyAfter: Number(applyAt) }
      : null;
  return {
    state: { policy, pending },
    datum: {
      current: complianceSettingsData(policy),
      next: pending ? complianceSettingsData(pending.policy) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/** A launched Settings instance (either the policy or the wallet config). */
export type SettingsInstance = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  applyDelay: number;
};

/**
 * Everything needed to re-derive an account. It names only public chain data
 * (seed UTxOs and key hashes), so it is safe to commit.
 */
export type AccountDeployment = {
  /** Typed Settings holding the CompliancePolicy (the institution owns it). */
  policySettings: SettingsInstance;
  /** Settings holding the wallet's M-of-N config. */
  walletSettings: SettingsInstance;
  /** The smart wallet's one-shot seed and admin key. */
  wallet: { seedUtxo: { txHash: string; outputIndex: number }; adminKeyHash: string };
  /** Per-transaction lovelace budget (lovelace_spending_limit `bound`). */
  spendingLimit: number;
};

function settingsParams(s: SettingsInstance): SettingsParams {
  const auth = { kind: "key", hash: s.authKeyHash } as const;
  return {
    seedUtxo: s.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: s.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** The policy Settings script (typed fork: `current` must be `Constr 0 [_]`). */
export const policySettingsScript = (s: SettingsInstance) =>
  settingsTypedScript(settingsParams(s));
/** The wallet-config Settings script. */
export const walletSettingsScript = (s: SettingsInstance) =>
  settingsScript(settingsParams(s));

const hashOf = (s: PlutusScript) => resolveScriptHash(s.code, s.version);

/** The compiled `compliance_gate` from the bundled blueprint. */
export function complianceGateCode(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build the on-chain component first (just build).",
    );
  }
  return findValidator(bundledBlueprint, "compliance_gate.withdraw");
}

/** `compliance_gate(wallet, wallet_token_name, settings_policy, settings_token_name)`. */
export function complianceGateScript(p: {
  walletHash: string;
  walletTokenName: string;
  settingsPolicy: string;
  settingsTokenName: string;
}): PlutusScript {
  const code = applyParamsToScript(
    complianceGateCode(),
    [mConStr1([p.walletHash]), p.walletTokenName, p.settingsPolicy, p.settingsTokenName],
    "Mesh",
  );
  return { code, version: "V3" };
}

/** Every script and address of an account, derived from its deployment. */
export function accountScripts(d: AccountDeployment, networkId: number) {
  const policy = policySettingsScript(d.policySettings);
  const walletCfg = walletSettingsScript(d.walletSettings);
  const policySettingsPolicy = hashOf(policy);
  const walletSettingsPolicy = hashOf(walletCfg);
  const wallet = smartWalletScript({
    seedUtxo: d.wallet.seedUtxo,
    settingsPolicy: walletSettingsPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: ACCOUNT_TOKEN_NAME,
    admin: { kind: "key", hash: d.wallet.adminKeyHash },
  });
  const walletHash = hashOf(wallet);
  const gate = complianceGateScript({
    walletHash,
    walletTokenName: ACCOUNT_TOKEN_NAME,
    settingsPolicy: policySettingsPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const limit = lovelaceSpendingLimitScript({
    wallet: { kind: "script", hash: walletHash },
    walletTokenName: ACCOUNT_TOKEN_NAME,
    bound: d.spendingLimit,
  });
  const datum: WalletDatum = {
    spenders: [
      { scriptHash: hashOf(gate), data: 0 },
      { scriptHash: hashOf(limit), data: 0 },
    ],
    depositors: [],
  };
  return {
    policy,
    policySettingsPolicy,
    policySettingsAddress: settingsScriptAddress(policy, networkId),
    walletCfg,
    walletSettingsPolicy,
    walletSettingsAddress: settingsScriptAddress(walletCfg, networkId),
    wallet,
    walletHash,
    walletAddress: smartWalletScriptAddress(wallet, networkId),
    accountUnit: walletHash + ACCOUNT_TOKEN_NAME,
    gate,
    gateHash: hashOf(gate),
    limit,
    limitHash: hashOf(limit),
    datum,
  };
}

/** The payment key hash of an address. */
export function keyHashOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key`);
  return pubKeyHash;
}

/** The hash inside an address's payment credential (key or script). */
export function paymentCredentialOf(address: string): string {
  const { pubKeyHash, scriptHash } = deserializeAddress(address);
  const h = pubKeyHash || scriptHash;
  if (!h) throw new Error(`${address} has no payment credential`);
  return h;
}

/** Why a payment request fails the policy, before anything is built. */
export type Verdict =
  | { ok: true }
  | { ok: false; reason: "paused" | "recipient_blocked" | "operator_not_accredited" | "over_budget" | "travel_rule_commitment_required" };

/**
 * The same checks the validators run, in plain TypeScript, so a frontend can
 * explain a refusal. The chain is still the judge: the scripts reject any
 * transaction that breaks a rule, whatever this function says.
 */
export function precheck(
  policy: CompliancePolicy,
  spendingLimit: number,
  req: { lovelace: bigint; operatorKeyHash: string; commitment?: string; recipientCredential?: string },
): Verdict {
  const outflow = req.lovelace + policy.feeLovelace;
  if (policy.paused) return { ok: false, reason: "paused" };
  if (req.recipientCredential && policy.blocked.includes(req.recipientCredential))
    return { ok: false, reason: "recipient_blocked" };
  if (!policy.operators.includes(req.operatorKeyHash))
    return { ok: false, reason: "operator_not_accredited" };
  if (outflow >= BigInt(spendingLimit)) return { ok: false, reason: "over_budget" };
  if (outflow > policy.travelRuleThreshold && !req.commitment)
    return { ok: false, reason: "travel_rule_commitment_required" };
  return { ok: true };
}

export type AccountsInput = {
  provider: ChainProvider;
  /** Pays fees, gets the change, and signs (the institution or its agent). */
  wallet: TxWallet;
  network: NetworkInput;
};

async function findByUnit(fetcher: IFetcher, address: string, unit: string) {
  const utxos = await fetcher.fetchAddressUTxOs(address, unit);
  const u = utxos.find((x) => x.output.plutusData !== undefined);
  // Some indexers (Yaci Store's address endpoint) report a data hash that is
  // not the hash of the inline datum they return; the datum is inline, so the
  // hash is redundant and Mesh would refuse the UTxO over it.
  if (u) u.output.dataHash = undefined;
  return u;
}

function minus(amount: Asset[], lovelace: bigint): Asset[] {
  return amount.map((a) =>
    a.unit === "lovelace"
      ? { unit: "lovelace", quantity: (BigInt(a.quantity) - lovelace).toString() }
      : a,
  );
}

/**
 * Builds every account transaction. Each method returns a built, UNSIGNED
 * transaction: sign it with `built.sign({ signers: [...] })` and submit.
 */
export class DPO2UAccounts {
  private readonly builder: TxBuilder;
  readonly networkId: 0 | 1;

  constructor(private readonly input: AccountsInput) {
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
  }

  private async payerKeyHash() {
    const { utxos, changeAddress } = await this.builder.readPayer(this.input.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    return { keyHash: keyHashOf(changeAddress), seed };
  }

  private async launch(
    script: (s: SettingsInstance) => PlutusScript,
    current: Data,
    applyDelay: number,
  ): Promise<{ built: BuiltTx; instance: SettingsInstance }> {
    const { keyHash, seed } = await this.payerKeyHash();
    const instance: SettingsInstance = {
      seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      authKeyHash: keyHash,
      applyDelay,
    };
    const parts = launchParts({
      script: script(instance),
      seedUtxo: toMeshUtxo(seed),
      datum: { current, next: null, nextApply: null },
      applyAuth: { kind: "key", hash: keyHash },
      networkId: this.networkId,
      // Room for a pending proposal of the same size later on.
      minUtxoLovelace: 4_000_000n,
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, instance };
  }

  /** Launch the compliance policy Settings, owned by the payer's key. */
  launchPolicy(policy: CompliancePolicy, applyDelay = 0) {
    return this.launch(policySettingsScript, complianceSettingsData(policy), applyDelay);
  }

  /** Launch the wallet-config Settings (M-of-N members), owned by the payer's key. */
  launchWalletConfig(members: string[], threshold: number, applyDelay = 0) {
    return this.launch(walletSettingsScript, walletConfigToData({ members, threshold }), applyDelay);
  }

  /**
   * Mint the account: the smart wallet NFT, with compliance_gate and
   * lovelace_spending_limit as spenders (both registered in the same tx).
   */
  async mintAccount(p: {
    policySettings: SettingsInstance;
    walletSettings: SettingsInstance;
    spendingLimit: number;
  }): Promise<{ built: BuiltTx; deployment: AccountDeployment }> {
    const { keyHash, seed } = await this.payerKeyHash();
    const deployment: AccountDeployment = {
      policySettings: p.policySettings,
      walletSettings: p.walletSettings,
      wallet: {
        seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
        adminKeyHash: keyHash,
      },
      spendingLimit: p.spendingLimit,
    };
    const s = accountScripts(deployment, this.networkId);
    const parts = walletMintParts({
      script: s.wallet,
      walletTokenName: ACCOUNT_TOKEN_NAME,
      seedUtxo: toMeshUtxo(seed),
      datum: s.datum,
      admin: { kind: "key", hash: keyHash },
      registerScripts: [s.gate, s.limit],
      networkId: this.networkId,
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, deployment };
  }
}

/** An existing account: read it, fund it, pay from it, change its policy. */
export class Account {
  readonly scripts: ReturnType<typeof accountScripts>;
  private readonly builder: TxBuilder;

  constructor(
    private readonly input: AccountsInput,
    readonly deployment: AccountDeployment,
  ) {
    const networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.scripts = accountScripts(deployment, networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  async walletUtxo(): Promise<UTxO> {
    const u = await findByUnit(this.input.provider, this.scripts.walletAddress, this.scripts.accountUnit);
    if (!u) throw new Error(`Account UTxO not found at ${this.scripts.walletAddress}`);
    return u;
  }

  async policyUtxo(): Promise<UTxO> {
    const u = await findByUnit(
      this.input.provider,
      this.scripts.policySettingsAddress,
      this.scripts.policySettingsPolicy + SETTINGS_TOKEN_NAME,
    );
    if (!u) throw new Error("Compliance policy Settings UTxO not found");
    return u;
  }

  async walletSettingsUtxo(): Promise<UTxO> {
    const u = await findByUnit(
      this.input.provider,
      this.scripts.walletSettingsAddress,
      this.scripts.walletSettingsPolicy + SETTINGS_TOKEN_NAME,
    );
    if (!u) throw new Error("Wallet config Settings UTxO not found");
    return u;
  }

  async readPolicy(): Promise<PolicyState> {
    return decodePolicySettings((await this.policyUtxo()).output.plutusData!).state;
  }

  async balance(): Promise<bigint> {
    const u = await this.walletUtxo();
    return BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  }

  /** Anyone can deposit lovelace (the account has no depositor scripts). */
  async deposit(lovelace: bigint): Promise<BuiltTx> {
    const parts = walletDepositParts({
      script: this.scripts.wallet,
      walletUtxo: await this.walletUtxo(),
      datum: this.scripts.datum,
      deposit: [{ unit: "lovelace", quantity: lovelace.toString() }],
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  /**
   * Pay `lovelace` from the account to `to`. `signers` are the members
   * approving (M-of-N); the operator must also sign the result. The
   * operator's fee leaves the account in its own output, which also carries
   * the Travel Rule commitment (32 bytes hex) when one is given.
   */
  async pay(p: {
    to: string;
    lovelace: bigint;
    signers: string[];
    operatorAddress: string;
    commitment?: string;
  }): Promise<BuiltTx> {
    const [walletUtxo, walletSettings, policyUtxo] = await Promise.all([
      this.walletUtxo(),
      this.walletSettingsUtxo(),
      this.policyUtxo(),
    ]);
    const { policy } = decodePolicySettings(policyUtxo.output.plutusData!).state;
    const operator = keyHashOf(p.operatorAddress);
    const fee = policy.feeLovelace;
    if (p.commitment !== undefined && !/^[0-9a-f]{64}$/.test(p.commitment)) {
      throw new Error("The Travel Rule commitment must be 32 bytes of hex");
    }
    const parts: PartEntry[] = [
      walletSpendParts({
        script: this.scripts.wallet,
        walletUtxo,
        settingsUtxo: walletSettings,
        datum: this.scripts.datum,
        payoutAddress: p.to,
        payoutAmount: [{ unit: "lovelace", quantity: p.lovelace.toString() }],
        changeAmount: minus(walletUtxo.output.amount, p.lovelace + fee),
        signers: [...p.signers, operator],
        spenderScripts: [this.scripts.gate, this.scripts.limit],
      }),
      referenceInput({ utxo: policyUtxo }),
      output({
        address: p.operatorAddress,
        value: { lovelace: fee },
        datum: p.commitment ? { type: "inline", data: p.commitment } : undefined,
      }),
    ];
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  /** Propose a new policy (the institution's key). Apply it after `applyAfter`. */
  async proposePolicy(policy: CompliancePolicy, now?: number) {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const utxo = await this.policyUtxo();
    const { datum } = decodePolicySettings(utxo.output.plutusData!);
    const s = this.deployment.policySettings;
    const timing = { validFrom, applyDelay: s.applyDelay, ttlMs: PROPOSE_TTL_MS };
    const parts = proposeParts({
      ...timing,
      script: this.scripts.policy,
      settingsUtxo: utxo,
      datum,
      newValue: complianceSettingsData(policy),
      proposeAuth: { kind: "key", hash: s.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /** Make the pending policy current. */
  async applyPolicy(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const utxo = await this.policyUtxo();
    const { datum } = decodePolicySettings(utxo.output.plutusData!);
    const parts = applyParts({
      script: this.scripts.policy,
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.policySettings.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}

// --------------------------------------------------------------------- vLEI

/** ISO 17442 check: 20 characters, the last two are mod-97 check digits. */
export function isValidLei(lei: string): boolean {
  if (!/^[0-9A-Z]{18}[0-9]{2}$/.test(lei)) return false;
  const digits = lei.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const d of digits) r = (r * 10 + Number(d)) % 97;
  return r === 1;
}

/**
 * The policy's `institution_id` for an institution identified by its LEI and
 * the SAID of its vLEI credential (KERI/ACDC). Only this hash goes on chain;
 * anyone holding the LEI and the SAID can recompute it. Verifying the vLEI
 * credential itself (signatures, issuer chain to GLEIF) is done off chain.
 */
export function vleiInstitutionId(lei: string, credentialSaid: string): string {
  if (!isValidLei(lei)) throw new Error(`${lei} is not a valid LEI (ISO 17442)`);
  if (!/^E[A-Za-z0-9_-]{43}$/.test(credentialSaid))
    throw new Error("credential SAID must be a 44-character CESR digest starting with E");
  return bytesToHex(sha256(new TextEncoder().encode(`dpo2u/vlei/v1|${lei}|${credentialSaid}`)));
}

/** Whether `policy.institutionId` commits to this LEI and vLEI credential. */
export function verifyVleiBinding(policy: CompliancePolicy, lei: string, credentialSaid: string): boolean {
  try {
    return vleiInstitutionId(lei, credentialSaid) === policy.institutionId;
  } catch {
    return false;
  }
}
