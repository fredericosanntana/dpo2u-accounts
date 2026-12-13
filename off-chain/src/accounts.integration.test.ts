import { existsSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, type NetworkInput, YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import {
  Account,
  type AccountDeployment,
  type CompliancePolicy,
  DPO2UAccounts,
  keyHashOf,
  paymentCredentialOf,
} from "./accounts.js";
import { hasBundledBlueprint } from "./blueprint.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";

// End-to-end test of DPO2U Accounts on a local Yaci devnet:
//
//   institution launches the compliance policy + wallet config, mints the
//   account (compliance_gate + lovelace_spending_limit registered) and funds
//   it; the AI agent (the only member) pays with the operator co-signing.
//
// Approved: small payment; large payment carrying a Travel Rule commitment.
// Refused by the scripts: unaccredited operator, large payment without a
// commitment, payment over the agent budget, payment to a blocked
// (sanctioned) recipient, any payment while paused.
//
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (ok(v)) return v;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

(canRun ? describe : describe.skip)("DPO2U Accounts on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;

  async function fundedWallet(): Promise<{ wallet: MeshWallet; address: string; keyHash: string }> {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    await provider.addressTopup(address, "10");
    await provider.addressTopup(address, "5000");
    await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 2);
    return { wallet, address, keyHash: keyHashOf(address) };
  }

  async function submit(built: BuiltTx, signers: MeshWallet[]): Promise<string> {
    await built.sign({ signers, partial: false });
    await built.submit();
    await waitForTx(provider, built.txHash);
    return built.txHash;
  }

  let institution: Awaited<ReturnType<typeof fundedWallet>>;
  let agent: Awaited<ReturnType<typeof fundedWallet>>;
  let operator: Awaited<ReturnType<typeof fundedWallet>>;
  let rogue: Awaited<ReturnType<typeof fundedWallet>>;
  let policy: CompliancePolicy;
  let deployment: AccountDeployment;

  beforeAll(async () => {
    institution = await fundedWallet();
    agent = await fundedWallet();
    operator = await fundedWallet();
    rogue = await fundedWallet();
    network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
  }, 300_000);

  it("enforces the compliance policy on every payment", async () => {
    const setup = new DPO2UAccounts({ provider, wallet: institution.wallet, network });
    policy = {
      paused: false,
      operators: [operator.keyHash],
      feeLovelace: 2n * ADA,
      travelRuleThreshold: 20n * ADA,
      // Hash of the institution's identifier (here a made-up vLEI string).
      institutionId: createHash("sha256").update("vLEI:demo-institution").digest("hex"),
      blocked: [],
    };

    // 1. Institution launches its policy and the wallet config (agent = 1-of-1).
    const p = await setup.launchPolicy(policy, 0);
    await submit(p.built, [institution.wallet]);
    const w = await setup.launchWalletConfig([agent.keyHash], 1, 0);
    await submit(w.built, [institution.wallet]);

    // 2. Mint the account with a 50 ADA per-payment budget for the agent.
    const m = await setup.mintAccount({
      policySettings: p.instance,
      walletSettings: w.instance,
      spendingLimit: Number(50n * ADA),
    });
    await submit(m.built, [institution.wallet]);
    deployment = m.deployment;

    const asInstitution = new Account({ provider, wallet: institution.wallet, network }, deployment);
    const asAgent = new Account({ provider, wallet: agent.wallet, network }, deployment);
    expect((await asInstitution.readPolicy()).policy).toEqual(policy);

    // 3. Fund it.
    await submit(await asInstitution.deposit(200n * ADA), [institution.wallet]);
    const funded = await asAgent.balance();

    const pay = (lovelace: bigint, op = operator, commitment?: string) =>
      asAgent.pay({
        to: rogue.address,
        lovelace,
        signers: [agent.keyHash],
        operatorAddress: op.address,
        commitment,
      });

    // 4. Approved: 5 ADA, co-signed by the accredited operator, fee paid.
    await submit(await pay(5n * ADA), [agent.wallet, operator.wallet]);
    expect(await asAgent.balance()).toBe(funded - 7n * ADA);

    // 5. Refused: an operator that is not accredited.
    await expect(pay(5n * ADA, rogue)).rejects.toThrow();

    // 6. Refused: 30 ADA crosses the Travel Rule threshold with no commitment.
    await expect(pay(30n * ADA)).rejects.toThrow();

    // 7. Approved: 30 ADA with a salted commitment to the off-chain payload.
    const commitment = createHash("sha256")
      .update(randomBytes(16))
      .update(JSON.stringify({ originator: "…", beneficiary: "…" }))
      .digest("hex");
    await submit(await pay(30n * ADA, operator, commitment), [agent.wallet, operator.wallet]);

    // 8. Refused: 60 ADA is over the agent's 50 ADA budget, even with a commitment.
    await expect(pay(60n * ADA, operator, commitment)).rejects.toThrow();

    // 9. Institution puts the recipient on the sanctions block list: refused.
    const blocked = { ...policy, blocked: [paymentCredentialOf(rogue.address)] };
    const block = await asInstitution.proposePolicy(blocked);
    await submit(block.built, [institution.wallet]);
    await waitUntil(provider, block.applyAfter);
    await submit(await asInstitution.applyPolicy(), [institution.wallet]);
    expect((await asInstitution.readPolicy()).policy.blocked).toEqual(blocked.blocked);
    await expect(pay(5n * ADA)).rejects.toThrow();

    // 10. Institution pauses the policy: every payment is refused.
    const proposal = await asInstitution.proposePolicy({ ...blocked, paused: true });
    await submit(proposal.built, [institution.wallet]);
    await waitUntil(provider, proposal.applyAfter);
    await submit(await asInstitution.applyPolicy(), [institution.wallet]);
    expect((await asInstitution.readPolicy()).policy.paused).toBe(true);
    await expect(pay(5n * ADA)).rejects.toThrow();
  }, 900_000);
});
