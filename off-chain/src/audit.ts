// Audit report for a DPO2U account, rebuilt from the chain alone (Blockfrost-style API).
//
// Every payment that left the account passed compliance_gate, so each one is
// evidence: who received it, the operator fee, and whether a Travel Rule
// commitment was attached. Refused payments never reach the chain; the policy
// in force at audit time is recorded instead.

import { paymentCredentialOf, type CompliancePolicy } from "./accounts.js";

type Amount = { unit: string; quantity: string };
type UtxoIO = { address: string; amount: Amount[]; inline_datum?: string | null; reference?: boolean; collateral?: boolean };
type TxUtxos = { hash: string; inputs: UtxoIO[]; outputs: UtxoIO[] };
type Getter = { get(path: string): Promise<unknown> };

export type AuditEntry = {
  txHash: string;
  time: string;
  kind: "account created" | "payment" | "deposit" | "other";
  outflowLovelace: string;
  recipients: { address: string; lovelace: string }[];
  operatorFeeLovelace: string;
  travelRuleCommitment: string | null;
};

const lovelace = (a: Amount[]) => BigInt(a.find((x) => x.unit === "lovelace")?.quantity ?? "0");

export async function auditAccount(
  provider: unknown,
  accountAddress: string,
  policy: CompliancePolicy,
): Promise<AuditEntry[]> {
  const api = provider as Getter;
  const list = (await api.get(`addresses/${accountAddress}/transactions?order=asc&count=100`)) as {
    tx_hash: string;
    block_time: number;
  }[];
  const operators = new Set(policy.operators);
  const out: AuditEntry[] = [];
  for (const [n, { tx_hash, block_time }] of list.entries()) {
    const u = (await api.get(`txs/${tx_hash}/utxos`)) as TxUtxos;
    const ins = u.inputs.filter((i) => !i.reference && !i.collateral && i.address === accountAddress);
    const back = u.outputs.filter((o) => o.address === accountAddress);
    const outflow = ins.reduce((s, i) => s + lovelace(i.amount), 0n) - back.reduce((s, o) => s + lovelace(o.amount), 0n);
    const others = u.outputs.filter((o) => o.address !== accountAddress);
    const isOp = (o: UtxoIO) => {
      try {
        return operators.has(paymentCredentialOf(o.address));
      } catch {
        return false;
      }
    };
    const opOut = others.filter(isOp);
    const commitment = others.map((o) => o.inline_datum ?? "").find((d) => /^5820[0-9a-f]{64}$/.test(d));
    out.push({
      txHash: tx_hash,
      time: new Date(block_time * 1000).toISOString(),
      kind: n === 0 ? "account created" : ins.length > 0 && outflow > 0n ? "payment" : outflow < 0n ? "deposit" : "other",
      outflowLovelace: String(outflow),
      recipients: ins.length > 0 ? others.filter((o) => !isOp(o)).map((o) => ({ address: o.address, lovelace: String(lovelace(o.amount)) })) : [],
      operatorFeeLovelace: String(opOut.reduce((s, o) => s + lovelace(o.amount), 0n)),
      travelRuleCommitment: commitment ? commitment.slice(4) : null,
    });
  }
  return out;
}

export function auditMarkdown(network: string, accountAddress: string, policy: CompliancePolicy, entries: AuditEntry[]): string {
  const ada = (l: string) => (Number(BigInt(l)) / 1e6).toFixed(2);
  const pays = entries.filter((e) => e.kind === "payment");
  const fees = pays.reduce((s, e) => s + BigInt(e.operatorFeeLovelace), 0n);
  const lines = [
    `# DPO2U Accounts audit report (${network})`,
    "",
    `Generated ${new Date().toISOString()} from the chain alone.`,
    "",
    `- Account: \`${accountAddress}\``,
    `- Policy now: paused=${policy.paused}, fee ${ada(String(policy.feeLovelace))} ADA, Travel Rule above ${ada(String(policy.travelRuleThreshold))} ADA, ${policy.operators.length} operator(s), ${policy.blocked.length} blocked credential(s)`,
    `- institution_id: \`${policy.institutionId}\``,
    `- Payments: ${pays.length}, operator fees paid: ${ada(String(fees))} ADA, with Travel Rule commitment: ${pays.filter((p) => p.travelRuleCommitment).length}`,
    "",
    "Every payment below passed compliance_gate on chain. Refused payments cannot exist on chain.",
    "",
    "| Time (UTC) | Kind | Outflow (ADA) | Operator fee (ADA) | Travel Rule commitment | Tx |",
    "|---|---|---|---|---|---|",
    ...entries.map(
      (e) =>
        `| ${e.time.replace("T", " ").slice(0, 19)} | ${e.kind} | ${ada(e.outflowLovelace)} | ${ada(e.operatorFeeLovelace)} | ${e.travelRuleCommitment ? `\`${e.travelRuleCommitment.slice(0, 16)}…\`` : "-"} | \`${e.txHash}\` |`,
    ),
    "",
    "Privacy: recipients appear as chain addresses only; Travel Rule payloads stay off chain with the operator.",
  ];
  return lines.join("\n") + "\n";
}
