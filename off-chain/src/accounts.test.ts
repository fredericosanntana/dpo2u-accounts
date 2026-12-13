import { describe, expect, it } from "vitest";
import { serializeData } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";

import {
  accountScripts,
  type AccountDeployment,
  complianceSettingsData,
  type CompliancePolicy,
  decodePolicySettings,
  precheck,
  isValidLei,
  verifyVleiBinding,
  vleiInstitutionId,
} from "./accounts.js";
import { hasBundledBlueprint } from "./blueprint.js";

// Offline: datum encoding, script derivation and the precheck are pure.
const ZERO = "00".repeat(32);
const KEY = "ab".repeat(28);
const policy: CompliancePolicy = {
  paused: false,
  operators: [KEY],
  feeLovelace: 2_000_000n,
  travelRuleThreshold: 20_000_000n,
  institutionId: "cd".repeat(32),
  blocked: [],
};
const deployment: AccountDeployment = {
  policySettings: { seedUtxo: { txHash: ZERO, outputIndex: 0 }, authKeyHash: KEY, applyDelay: 0 },
  walletSettings: { seedUtxo: { txHash: ZERO, outputIndex: 1 }, authKeyHash: KEY, applyDelay: 0 },
  wallet: { seedUtxo: { txHash: ZERO, outputIndex: 2 }, adminKeyHash: KEY },
  spendingLimit: 50_000_000,
};

describe("compliance policy datum", () => {
  it("round-trips through the Settings datum", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: complianceSettingsData(policy), next: null, nextApply: null }),
    );
    expect(decodePolicySettings(cbor).state).toEqual({ policy, pending: null });
  });

  it("decodes a pending proposal", () => {
    const paused = { ...policy, paused: true };
    const cbor = serializeData(
      settingsDatumToData({
        current: complianceSettingsData(policy),
        next: complianceSettingsData(paused),
        nextApply: 123,
      }),
    );
    expect(decodePolicySettings(cbor).state.pending).toEqual({ policy: paused, applyAfter: 123 });
  });
});

describe("precheck mirrors the validator rules", () => {
  const req = { lovelace: 5_000_000n, operatorKeyHash: KEY };
  it("approves a small payment", () => expect(precheck(policy, 50_000_000, req)).toEqual({ ok: true }));
  it("refuses when paused", () =>
    expect(precheck({ ...policy, paused: true }, 50_000_000, req)).toMatchObject({ reason: "paused" }));
  it("refuses a blocked recipient", () =>
    expect(
      precheck({ ...policy, blocked: ["99".repeat(28)] }, 50_000_000, { ...req, recipientCredential: "99".repeat(28) }),
    ).toMatchObject({ reason: "recipient_blocked" }));
  it("round-trips a block list", () => {
    const p = { ...policy, blocked: ["99".repeat(28), "88".repeat(28)] };
    const cbor = serializeData(settingsDatumToData({ current: complianceSettingsData(p), next: null, nextApply: null }));
    expect(decodePolicySettings(cbor).state.policy.blocked).toEqual(p.blocked);
  });
  it("refuses an unaccredited operator", () =>
    expect(precheck(policy, 50_000_000, { ...req, operatorKeyHash: "ee".repeat(28) })).toMatchObject({
      reason: "operator_not_accredited",
    }));
  it("needs a commitment above the threshold", () =>
    expect(precheck(policy, 50_000_000, { ...req, lovelace: 30_000_000n })).toMatchObject({
      reason: "travel_rule_commitment_required",
    }));
  it("refuses over the budget (fee included)", () =>
    expect(precheck(policy, 50_000_000, { ...req, lovelace: 48_000_000n, commitment: ZERO })).toMatchObject({
      reason: "over_budget",
    }));
});

describe.skipIf(!hasBundledBlueprint())("account scripts", () => {
  it("derive deterministically and list both spenders", () => {
    const a = accountScripts(deployment, 0);
    const b = accountScripts(deployment, 0);
    expect(a.gateHash).toBe(b.gateHash);
    expect(a.datum.spenders.map((s) => s.scriptHash)).toEqual([a.gateHash, a.limitHash]);
    expect(a.walletAddress.startsWith("addr_test1")).toBe(true);
  });
  it("bind the gate to its wallet", () => {
    const other = accountScripts({ ...deployment, wallet: { ...deployment.wallet, seedUtxo: { txHash: ZERO, outputIndex: 9 } } }, 0);
    expect(other.gateHash).not.toBe(accountScripts(deployment, 0).gateHash);
  });
});

describe("vLEI binding", () => {
  const LEI = "984500DPO2UDEMO00115"; // fictitious demo LEI with valid check digits
  const SAID = "EGiXnju0kekmbxefvkgd6lqyk0DcE4Tl6zdj67V_7Xlg"; // demo credential digest
  it("checks LEI check digits", () => {
    expect(isValidLei(LEI)).toBe(true);
    expect(isValidLei("984500DPO2UDEMO00116")).toBe(false);
  });
  it("binds and verifies", () => {
    const p = { ...policy, institutionId: vleiInstitutionId(LEI, SAID) };
    expect(p.institutionId).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyVleiBinding(p, LEI, SAID)).toBe(true);
    expect(verifyVleiBinding(p, LEI, "E" + SAID.slice(1, -1) + "A")).toBe(false);
    expect(verifyVleiBinding(policy, LEI, SAID)).toBe(false);
  });
  it("rejects a malformed SAID", () => expect(() => vleiInstitutionId(LEI, "nope")).toThrow());
});
