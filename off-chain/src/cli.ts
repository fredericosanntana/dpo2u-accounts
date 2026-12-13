import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

import { output, TxBuilder, type BuiltTx, type MeshWallet } from "@meshsdk/core";

import {
  Account,
  type CompliancePolicy,
  DPO2UAccounts,
  keyHashOf,
  paymentCredentialOf,
  precheck,
  verifyVleiBinding,
  vleiInstitutionId,
} from "./accounts.js";
import { auditAccount, auditMarkdown } from "./audit.js";
import { hasBundledBlueprint } from "./blueprint.js";
import { operatorApprovalUrl } from "./gamechanger.js";
import {
  type AccountsEnv,
  type ChainProvider,
  createProvider,
  deploymentFile,
  deploymentName,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
  walletFor,
} from "./node.js";

// DPO2U Accounts CLI (`npx tsx src/cli.ts <command>`, or the off-chain Justfile).
//
//   status                       blueprint, env, policy and balance
//   deploy [limitAda]            policy + wallet config + account (+ funds it)
//   deposit <ada>                institution adds funds
//   pay <address> <ada> [--travel-rule]
//                                agent pays; the operator co-signs
//   pay <address> <ada> [--travel-rule] --gamechanger <operatorAddress>
//                                agent half-signs; prints a GameChanger link
//                                for the operator to sign and submit
//   add-operator <address>       institution accredits another operator
//   block|unblock <address>      institution edits the sanctions block list
//   audit                        rebuild the audit report from the chain
//   link-vlei <LEI> <SAID>       institution binds its policy to its vLEI credential
//   verify-vlei <LEI> <SAID>     anyone checks that binding against the chain
//   pause | unpause              institution changes the policy

const ADA = 1_000_000n;
const ada = (s: string) => BigInt(Math.round(Number(s) * 1_000_000));
const fmt = (l: bigint) => `${Number(l) / 1e6} ADA`;

async function ctx() {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Run `just build` at the project root first.");
  }
  const env = loadEnv();
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  return { env, provider, network };
}

async function send(provider: ChainProvider, built: BuiltTx, signers: MeshWallet[], what: string) {
  await built.sign({ signers, partial: false });
  await built.submit();
  console.log(`  ${what}: ${built.txHash}`);
  await waitForTx(provider, built.txHash);
  // Public indexers can serve a tx before the payer's address index has its
  // change; wait for it so the next build does not reuse spent inputs.
  const payer = await signers[0]!.getChangeAddress();
  for (let i = 0; i < 40; i++) {
    const utxos = await provider.fetchAddressUTxOs(payer).catch(() => []);
    if (utxos.some((u) => u.input.txHash === built.txHash)) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

function demoPolicy(operatorKeyHash: string): CompliancePolicy {
  const institutionRef = process.env.INSTITUTION_ID ?? "vLEI:demo-institution";
  return {
    paused: false,
    operators: [operatorKeyHash],
    feeLovelace: 2n * ADA,
    travelRuleThreshold: ada(process.env.TRAVEL_RULE_THRESHOLD_ADA ?? "20"),
    // Only the hash of the identifier goes on chain.
    institutionId: createHash("sha256").update(institutionRef).digest("hex"),
    blocked: [],
  };
}

function account(c: Awaited<ReturnType<typeof ctx>>, wallet: MeshWallet) {
  const d = loadDeployment(deploymentName(c.env));
  if (!d) throw new Error(`No ${deploymentFile(deploymentName(c.env))}. Run deploy first.`);
  return new Account({ provider: c.provider, wallet, network: c.network }, d);
}

async function status() {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Run `just build` at the project root.");
    return;
  }
  const c = await ctx();
  console.log(`Network: ${deploymentName(c.env)} via ${c.env.provider.kind}`);
  const d = loadDeployment(deploymentName(c.env));
  if (!d) {
    console.log(`No deployment yet (${deploymentFile(deploymentName(c.env))}). Run: just deploy`);
    return;
  }
  const a = new Account({ provider: c.provider, wallet: undefined as never, network: c.network }, d);
  const s = a.scripts;
  console.log(`Account address:        ${s.walletAddress}`);
  console.log(`Account NFT policy:     ${s.walletHash}`);
  console.log(`compliance_gate hash:   ${s.gateHash}`);
  console.log(`spending limit hash:    ${s.limitHash}`);
  console.log(`Policy Settings policy: ${s.policySettingsPolicy}`);
  console.log(`Wallet Settings policy: ${s.walletSettingsPolicy}`);
  const { policy, pending } = await a.readPolicy();
  console.log(`Policy: paused=${policy.paused} fee=${fmt(policy.feeLovelace)} ` +
    `travelRule>${fmt(policy.travelRuleThreshold)} operators=${policy.operators.length} blocked=${policy.blocked.length}`);
  if (pending) console.log(`  pending change, apply after ${new Date(pending.applyAfter).toISOString()}`);
  console.log(`Balance: ${fmt(await a.balance())}  budget/payment < ${fmt(BigInt(d.spendingLimit))}`);
}

async function deploy(limitAda = "50") {
  const c = await ctx();
  const institution = await walletFor(c.env, c.provider, "institution");
  const agent = await walletFor(c.env, c.provider, "agent");
  const operator = await walletFor(c.env, c.provider, "operator");
  const instAddr = await institution.getChangeAddress();
  const agentAddr = await agent.getChangeAddress();
  if (await topupOnDevnet(c.provider, instAddr, "5000")) await new Promise((r) => setTimeout(r, 3000));
  const setup = new DPO2UAccounts({ provider: c.provider, wallet: institution, network: c.network });
  const policy = demoPolicy(keyHashOf(await operator.getChangeAddress()));

  console.log("Deploying DPO2U Accounts to", deploymentName(c.env));
  const p = await setup.launchPolicy(policy, Number(process.env.APPLY_DELAY_MS ?? "0"));
  await send(c.provider, p.built, [institution], "compliance policy Settings");
  const w = await setup.launchWalletConfig([keyHashOf(agentAddr)], 1, 0);
  await send(c.provider, w.built, [institution], "wallet config Settings");
  const m = await setup.mintAccount({
    policySettings: p.instance,
    walletSettings: w.instance,
    spendingLimit: Number(ada(limitAda)),
  });
  await send(c.provider, m.built, [institution], "account mint (gate + limit registered)");
  saveDeployment(deploymentName(c.env), m.deployment);

  const a = new Account({ provider: c.provider, wallet: institution, network: c.network }, m.deployment);
  await send(c.provider, await a.deposit(200n * ADA), [institution], "deposit 200 ADA");
  await fundAgent(c, institution, agentAddr, 25n * ADA);
  console.log(`Saved ${deploymentFile(deploymentName(c.env))}`);
  await status();
}

/** The agent pays its own transaction fees: give it a small float. */
async function fundAgent(
  c: Awaited<ReturnType<typeof ctx>>,
  institution: MeshWallet,
  agentAddr: string,
  lovelace: bigint,
) {
  const fund = await new TxBuilder({ network: c.network, provider: c.provider }).build(
    [output({ address: agentAddr, value: { lovelace } })],
    { payer: institution },
  );
  await send(c.provider, fund, [institution], `agent fee float ${fmt(lovelace)}`);
}

async function pay(to: string, amount: string, travelRule: boolean, gcOperator?: string) {
  const c = await ctx();
  const agent = await walletFor(c.env, c.provider, "agent");
  // With --gamechanger the operator is a GameChanger wallet: the agent only
  // half-signs, and the operator signs and submits from a link.
  const operator = gcOperator ? null : await walletFor(c.env, c.provider, "operator");
  const a = account(c, agent);
  const lovelace = ada(amount);
  let commitment: string | undefined;
  if (travelRule) {
    // The payload stays off chain (with the operator); only a salted hash goes on chain.
    const salt = randomBytes(16).toString("hex");
    const payload = JSON.stringify({ originator: "institution", beneficiary: to, lovelace: String(lovelace) });
    commitment = createHash("sha256").update(salt).update(payload).digest("hex");
    console.log(`Travel Rule commitment ${commitment} (salt kept off chain: ${salt})`);
  }
  const operatorAddress = gcOperator ?? (await operator!.getChangeAddress());
  const { policy } = await a.readPolicy();
  const verdict = precheck(policy, a.deployment.spendingLimit, {
    lovelace,
    operatorKeyHash: keyHashOf(operatorAddress),
    commitment,
    recipientCredential: paymentCredentialOf(to),
  });
  console.log(`Precheck: ${verdict.ok ? "approve" : `refuse (${verdict.reason})`}`);
  try {
    const built = await a.pay({
      to,
      lovelace,
      signers: [keyHashOf(await agent.getChangeAddress())],
      operatorAddress,
      commitment,
    });
    if (!operator) {
      await built.sign({ signers: [agent] });
      const summary = `Agent pays ${fmt(lovelace)} to ${to.slice(0, 20)}…; your fee ${fmt(policy.feeLovelace)}` +
        (commitment ? "; Travel Rule commitment attached" : "");
      const url = await operatorApprovalUrl(built.partialTx, summary, c.env.network === "mainnet" ? "mainnet" : "preprod");
      const pending = {
        txHash: built.txHash,
        to,
        lovelace: String(lovelace),
        operatorAddress,
        commitment: commitment ?? null,
        createdAt: new Date().toISOString(),
        summary,
        cbor: built.partialTx,
        gamechangerUrl: url,
      };
      mkdirSync("pending", { recursive: true });
      writeFileSync(`pending/${built.txHash}.json`, `${JSON.stringify(pending, null, 2)}\n`);
      console.log(`Half-signed by the agent: pending/${built.txHash}.json`);
      console.log(`Operator approves in GameChanger:\n${url}`);
      return;
    }
    await send(c.provider, built, [agent, operator], `paid ${fmt(lovelace)}`);
  } catch (err) {
    console.log(`Refused by the validators: ${err instanceof Error ? err.message.split("\n")[0] : err}`);
    process.exitCode = 1;
  }
}

async function setPaused(paused: boolean) {
  const c = await ctx();
  const institution = await walletFor(c.env, c.provider, "institution");
  const a = account(c, institution);
  const { policy } = await a.readPolicy();
  const proposal = await a.proposePolicy({ ...policy, paused });
  await send(c.provider, proposal.built, [institution], `propose paused=${paused}`);
  await waitUntil(c.provider, proposal.applyAfter);
  await send(c.provider, await a.applyPolicy(), [institution], "apply");
}

/** The institution accredits another operator (propose + apply). */
async function addOperator(address: string) {
  const c = await ctx();
  const institution = await walletFor(c.env, c.provider, "institution");
  const a = account(c, institution);
  const { policy } = await a.readPolicy();
  const key = keyHashOf(address);
  if (policy.operators.includes(key)) {
    console.log("Already accredited.");
    return;
  }
  const proposal = await a.proposePolicy({ ...policy, operators: [...policy.operators, key] });
  await send(c.provider, proposal.built, [institution], `propose operator ${key}`);
  await waitUntil(c.provider, proposal.applyAfter);
  await send(c.provider, await a.applyPolicy(), [institution], "apply");
}

/** The institution adds / removes an address on the policy's block list (propose + apply). */
async function setBlocked(address: string, block: boolean) {
  const c = await ctx();
  const institution = await walletFor(c.env, c.provider, "institution");
  const a = account(c, institution);
  const { policy } = await a.readPolicy();
  const cred = paymentCredentialOf(address);
  const blocked = block
    ? [...new Set([...policy.blocked, cred])]
    : policy.blocked.filter((b) => b !== cred);
  if (blocked.length === policy.blocked.length) {
    console.log(block ? "Already blocked." : "Not on the block list.");
    return;
  }
  const proposal = await a.proposePolicy({ ...policy, blocked });
  await send(c.provider, proposal.built, [institution], `propose ${block ? "block" : "unblock"} ${cred}`);
  await waitUntil(c.provider, proposal.applyAfter);
  await send(c.provider, await a.applyPolicy(), [institution], "apply");
}

/** The institution binds its policy to its LEI + vLEI credential (propose + apply). */
async function linkVlei(lei: string, said: string) {
  const c = await ctx();
  const institution = await walletFor(c.env, c.provider, "institution");
  const a = account(c, institution);
  const { policy } = await a.readPolicy();
  const institutionId = vleiInstitutionId(lei, said);
  if (policy.institutionId === institutionId) {
    console.log("Already bound to this LEI and credential.");
    return;
  }
  const proposal = await a.proposePolicy({ ...policy, institutionId });
  await send(c.provider, proposal.built, [institution], `propose institution_id ${institutionId}`);
  await waitUntil(c.provider, proposal.applyAfter);
  await send(c.provider, await a.applyPolicy(), [institution], "apply");
}

/** Anyone: does the on-chain policy commit to this LEI + vLEI credential? */
async function verifyVlei(lei: string, said: string) {
  const c = await ctx();
  const { policy } = await account(c, await walletFor(c.env, c.provider, "institution")).readPolicy();
  const ok = verifyVleiBinding(policy, lei, said);
  console.log(`institution_id on chain: ${policy.institutionId}`);
  console.log(ok ? `MATCH: the account's policy is bound to LEI ${lei} (vLEI credential ${said})` : "NO MATCH");
  if (!ok) process.exitCode = 1;
}

/** Rebuild the account's audit report from the chain (writes audit/<network>-report.{md,json}). */
async function audit() {
  const c = await ctx();
  const a = account(c, await walletFor(c.env, c.provider, "institution"));
  const { policy } = await a.readPolicy();
  const entries = await auditAccount(c.provider, a.scripts.walletAddress, policy);
  const name = deploymentName(c.env);
  mkdirSync("audit", { recursive: true });
  writeFileSync(`audit/${name}-report.json`, JSON.stringify({ account: a.scripts.walletAddress, entries }, null, 2) + "\n");
  const md = auditMarkdown(name, a.scripts.walletAddress, policy, entries);
  writeFileSync(`audit/${name}-report.md`, md);
  console.log(md);
}

async function deposit(amount: string) {
  const c = await ctx();
  const institution = await walletFor(c.env, c.provider, "institution");
  await send(c.provider, await account(c, institution).deposit(ada(amount)), [institution], "deposit");
}

const [cmd, ...args] = process.argv.slice(2);
const run: Record<string, () => Promise<void>> = {
  status,
  deploy: () => deploy(args[0]),
  deposit: () => deposit(args[0] ?? "10"),
  pay: () => {
    const gi = args.indexOf("--gamechanger");
    return pay(args[0]!, args[1]!, args.includes("--travel-rule"), gi >= 0 ? args[gi + 1] : undefined);
  },
  "add-operator": () => addOperator(args[0]!),
  block: () => setBlocked(args[0]!, true),
  audit,
  "link-vlei": () => linkVlei(args[0]!, args[1]!),
  "verify-vlei": () => verifyVlei(args[0]!, args[1]!),
  unblock: () => setBlocked(args[0]!, false),
  "fund-agent": async () => {
    const c = await ctx();
    const institution = await walletFor(c.env, c.provider, "institution");
    const agent = await walletFor(c.env, c.provider, "agent");
    await fundAgent(c, institution, await agent.getChangeAddress(), ada(args[0] ?? "25"));
  },
  pause: () => setPaused(true),
  unpause: () => setPaused(false),
};
const fn = run[cmd ?? "status"];
if (!fn) {
  console.error(`Unknown command ${cmd}. Commands: ${Object.keys(run).join(", ")}`);
  process.exit(2);
}
fn().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

export type { AccountsEnv };
