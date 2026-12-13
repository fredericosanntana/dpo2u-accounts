import { describe, expect, it } from "vitest";
import { auditAccount, auditMarkdown } from "./audit.js";
import type { CompliancePolicy } from "./accounts.js";

const ACC = "addr_test1wpcgcx5fczgnzrtj5xj68f0u9f7wj9ph2s8efvt3mrtamfqxynpkl";
const OP = "addr_test1qpnegfwg7qqq6f7usz6j9t7qngsf2v6s2lhyt5a87925u8vk0hqrexm8d5dspxc6jktqkhts3mg5c3hgvmntdrfcmk3qz8628x";
const TO = "addr_test1qree2l323trheem3d6agayj8cu2xwh4vqdlsjarm9e6377efeprtqlhy6w4zutf8mpe5y2gk7h5qra0rel9uzr6fxerq9nqvn3";
const policy: CompliancePolicy = {
  paused: false,
  operators: ["679425c8f0000d27dc80b522afc09a2095335057ee45d3a7f1554e1d"],
  feeLovelace: 2_000_000n,
  travelRuleThreshold: 20_000_000n,
  institutionId: "00",
  blocked: [],
};
const L = (q: number) => [{ unit: "lovelace", quantity: String(q) }];
const C = "ab".repeat(32);
const chain: Record<string, unknown> = {
  [`addresses/${ACC}/transactions?order=asc&count=100`]: [
    { tx_hash: "m", block_time: 1 },
    { tx_hash: "p", block_time: 2 },
  ],
  "txs/m/utxos": { hash: "m", inputs: [{ address: TO, amount: L(10e6) }], outputs: [{ address: ACC, amount: L(2e6) }] },
  "txs/p/utxos": {
    hash: "p",
    inputs: [{ address: ACC, amount: L(100e6) }],
    outputs: [
      { address: ACC, amount: L(68e6) },
      { address: TO, amount: L(30e6) },
      { address: OP, amount: L(2e6), inline_datum: "5820" + C },
    ],
  },
};
const provider = { get: async (p: string) => chain[p] };

describe("audit report", () => {
  it("classifies payments, fees and Travel Rule commitments from chain data", async () => {
    const e = await auditAccount(provider, ACC, policy);
    expect(e[0]!.kind).toBe("account created");
    expect(e[1]).toMatchObject({ kind: "payment", outflowLovelace: "32000000", operatorFeeLovelace: "2000000", travelRuleCommitment: C });
    expect(e[1]!.recipients).toEqual([{ address: TO, lovelace: "30000000" }]);
    expect(auditMarkdown("test", ACC, policy, e)).toContain("Payments: 1, operator fees paid: 2.00 ADA, with Travel Rule commitment: 1");
  });
});
