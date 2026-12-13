import { BrowserWallet } from "@meshsdk/core";
import {
  Account,
  operatorApprovalUrl,
  type PolicyState,
  precheck,
  auditAccount,
  type AuditEntry,
  verifyVleiBinding,
  type Verdict,
} from "dpo2u-accounts-off-chain";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ada, DEPLOYMENT, explorer, NETWORK, provider, providerConfigured, readAccount, STORED_KEY } from "./chain";

type Tx = { tx_hash: string; block_time: number };

const REASONS: Record<Exclude<Verdict, { ok: true }>["reason"], { title: string; rule: string }> = {
  paused: {
    title: "Policy paused",
    rule: "The institution paused its compliance policy (Settings UTxO). compliance_gate refuses every spend until it is unpaused.",
  },
  recipient_blocked: {
    title: "Recipient on the block list",
    rule: "The policy's block list (e.g. public sanctions entries) names this recipient's payment credential. compliance_gate refuses any output that pays it.",
  },
  operator_not_accredited: {
    title: "Operator not accredited",
    rule: "Only an operator listed in the policy, who both signs the transaction and receives the fee output, can approve a spend.",
  },
  over_budget: {
    title: "Over the agent's budget",
    rule: "lovelace_spending_limit (contracts-library) caps what leaves the account in one transaction, operator fee included.",
  },
  travel_rule_commitment_required: {
    title: "Travel Rule data missing",
    rule: "Above the threshold, the operator's output must carry a 32-byte salted commitment to the off-chain Travel Rule payload.",
  },
};

function short(h: string, n = 10) {
  return h.length > 2 * n ? `${h.slice(0, n)}…${h.slice(-6)}` : h;
}

function Copy({ value, href }: { value: string; href?: string }) {
  return (
    <span className="mono">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer">
          {short(value)}
        </a>
      ) : (
        short(value)
      )}
      <button className="ghost" title="Copy" onClick={() => navigator.clipboard.writeText(value)}>
        ⧉
      </button>
    </span>
  );
}

export function App() {
  const account = useMemo(() => (providerConfigured ? readAccount() : null), []);
  const s = account?.scripts;
  const [state, setState] = useState<PolicyState | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!account || !provider) return;
    try {
      const [st, bal, hist] = await Promise.all([
        account.readPolicy(),
        account.balance(),
        provider.get(`addresses/${account.scripts.walletAddress}/transactions?order=desc&count=8`) as Promise<Tx[]>,
      ]);
      setState(st);
      setBalance(bal);
      setTxs(hist);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [account]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 20_000);
    return () => clearInterval(t);
  }, [refresh]);

  return (
    <div className="page">
      <header>
        <div>
          <div className="brand">
            DPO2U <span>Accounts</span>
          </div>
          <p className="tagline">
            Business smart accounts for institutions that put money in the hands of software. An AI agent spends; an
            accredited compliance operator approves; the chain enforces the institution's policy.
          </p>
        </div>
        <div className="badges">
          <span className="badge">{NETWORK}</span>
          <span className={`badge ${state?.policy.paused ? "bad" : "good"}`}>
            {state ? (state.policy.paused ? "policy paused" : "policy active") : "…"}
          </span>
        </div>
      </header>

      {!providerConfigured && (
        <div className="card warn">
          No provider key. Copy <code>frontend/.env.example</code> to <code>frontend/.env</code> and set a Demeter port
          (<code>VITE_DEMETER_URL</code> + <code>VITE_DEMETER_API_KEY</code>) or <code>VITE_BLOCKFROST_PROJECT_ID</code>.
          <KeyForm />
        </div>
      )}
      {error && <div className="card warn">Chain read failed: {error}</div>}

      <div className="grid">
        <section className="card">
          <h2>Agent account</h2>
          <div className="big">{balance === null ? "…" : ada(balance)}</div>
          <dl>
            <dt>Address</dt>
            <dd>{s && <Copy value={s.walletAddress} href={explorer("address", s.walletAddress)} />}</dd>
            <dt>Budget per payment</dt>
            <dd>{`< ${ada(DEPLOYMENT.spendingLimit)}`} (lovelace_spending_limit)</dd>
            <dt>Members</dt>
            <dd>1-of-1: the AI agent's key (wallet config Settings)</dd>
            <dt>Account NFT policy</dt>
            <dd>{s && <Copy value={s.walletHash} href={explorer("tokenPolicy", s.walletHash)} />}</dd>
          </dl>
        </section>

        <section className="card">
          <h2>Compliance policy</h2>
          {state ? (
            <dl>
              <dt>Status</dt>
              <dd>{state.policy.paused ? "Paused: every spend refused" : "Active"}</dd>
              <dt>Operator fee</dt>
              <dd>{ada(state.policy.feeLovelace)} per approved payment, paid on chain</dd>
              <dt>Travel Rule threshold</dt>
              <dd>{`> ${ada(state.policy.travelRuleThreshold)} needs a payload commitment`}</dd>
              <dt>Block list</dt>
              <dd>
                {state.policy.blocked.length === 0
                  ? "empty"
                  : state.policy.blocked.map((b) => (
                      <div key={b}>
                        <Copy value={b} />
                      </div>
                    ))}
              </dd>
              <dt>Accredited operators</dt>
              <dd>
                {state.policy.operators.map((o) => (
                  <div key={o}>
                    <Copy value={o} />
                  </div>
                ))}
              </dd>
              <dt>Institution id (hash)</dt>
              <dd>
                <Copy value={state.policy.institutionId} />
                <VleiCheck institutionId={state.policy.institutionId} policy={state.policy} />
              </dd>
              {state.pending && (
                <>
                  <dt>Pending change</dt>
                  <dd>
                    paused={String(state.pending.policy.paused)} after{" "}
                    {new Date(state.pending.applyAfter).toLocaleString()}
                  </dd>
                </>
              )}
            </dl>
          ) : (
            <p className="muted">Loading the Settings UTxO…</p>
          )}
        </section>

        {state && <Simulator state={state} />}

        <section className="card">
          <h2>Recent account transactions</h2>
          {txs.length === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <ul className="txs">
              {txs.map((t) => (
                <li key={t.tx_hash}>
                  <a className="mono" href={explorer("transaction", t.tx_hash)} target="_blank" rel="noreferrer">
                    {short(t.tx_hash, 12)}
                  </a>
                  <span className="muted">{new Date(t.block_time * 1000).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {account && <Deposit account={account} onDone={refresh} />}

        <Approvals />

        {account && state && <AuditCard address={account.scripts.walletAddress} policy={state.policy} />}

        <section className="card wide">
          <h2>On-chain artifacts (preprod)</h2>
          {s && (
            <table>
              <tbody>
                <tr>
                  <td>compliance_gate (withdraw-0 spender, this project)</td>
                  <td>
                    <Copy value={s.gateHash} />
                  </td>
                </tr>
                <tr>
                  <td>lovelace_spending_limit (contracts-library)</td>
                  <td>
                    <Copy value={s.limitHash} />
                  </td>
                </tr>
                <tr>
                  <td>Smart wallet (contracts-library) address</td>
                  <td>
                    <Copy value={s.walletAddress} href={explorer("address", s.walletAddress)} />
                  </td>
                </tr>
                <tr>
                  <td>Compliance policy Settings (typed) policy id</td>
                  <td>
                    <Copy value={s.policySettingsPolicy} href={explorer("tokenPolicy", s.policySettingsPolicy)} />
                  </td>
                </tr>
                <tr>
                  <td>Wallet config Settings policy id</td>
                  <td>
                    <Copy value={s.walletSettingsPolicy} href={explorer("tokenPolicy", s.walletSettingsPolicy)} />
                  </td>
                </tr>
              </tbody>
            </table>
          )}
          <p className="muted small">
            Privacy by design (LGPD/GDPR): the chain holds only key hashes, the institution id hash, public sanctioned addresses and salted Travel Rule
            commitments. The payload itself stays off chain with the operator, who acts as processor for the institution
            (controller).
          </p>
        </section>
      </div>
      <footer className="muted small">
        Built for the Cardano DevX Hackathon 2026 with cardano-init, IOG contracts-library, Aiken and MeshJS.
      </footer>
    </div>
  );
}

function AuditCard({ address, policy }: { address: string; policy: PolicyState["policy"] }) {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      setRows(await auditAccount(provider, address, policy));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const pays = rows?.filter((r) => r.kind === "payment") ?? [];
  const fees = pays.reduce((a, r) => a + BigInt(r.operatorFeeLovelace), 0n);
  return (
    <section className="card wide">
      <h2>Audit report (rebuilt from the chain)</h2>
      <p className="muted small">
        Every payment listed passed compliance_gate on chain; refused payments cannot exist. Same report as{" "}
        <span className="mono">just -f off-chain/Justfile audit</span>.
      </p>
      <button className="button" onClick={run} disabled={busy}>
        {busy ? "Reading the chain…" : rows ? "Rebuild" : "Build audit report"}
      </button>
      {err && <p className="muted small">{err}</p>}
      {rows && (
        <>
          <p>
            <strong>{pays.length}</strong> payments · <strong>{ada(fees)}</strong> operator fees ·{" "}
            <strong>{pays.filter((p) => p.travelRuleCommitment).length}</strong> with a Travel Rule commitment
          </p>
          <table>
            <tbody>
              {rows.map((r) => (
                <tr key={r.txHash}>
                  <td>{r.time.replace("T", " ").slice(0, 16)}</td>
                  <td>{r.kind}</td>
                  <td>{ada(BigInt(r.outflowLovelace))}</td>
                  <td>fee {ada(BigInt(r.operatorFeeLovelace))}</td>
                  <td>{r.travelRuleCommitment ? "Travel Rule ✓" : "-"}</td>
                  <td>
                    <a className="mono" href={explorer("transaction", r.txHash)} target="_blank" rel="noreferrer">
                      {short(r.txHash, 8)}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

// Fictitious demo LEI (valid ISO 17442 check digits) and demo vLEI credential SAID.
const DEMO_LEI = "984500DPO2UDEMO00115";
const DEMO_SAID = "EGiXnju0kekmbxefvkgd6lqyk0DcE4Tl6zdj67V_7Xlg";

function VleiCheck({ policy }: { institutionId: string; policy: PolicyState["policy"] }) {
  const [lei, setLei] = useState(DEMO_LEI);
  const [said, setSaid] = useState(DEMO_SAID);
  const ok = verifyVleiBinding(policy, lei.trim(), said.trim());
  return (
    <details className="small">
      <summary>Verify vLEI binding</summary>
      <label>
        LEI
        <input value={lei} onChange={(e) => setLei(e.target.value)} />
      </label>
      <label>
        vLEI credential SAID
        <input value={said} onChange={(e) => setSaid(e.target.value)} />
      </label>
      <div className={`verdict ${ok ? "good" : "bad"}`}>
        <strong>{ok ? "Match" : "No match"}</strong>
        <span>
          {ok
            ? "The on-chain policy commits to this LEI and vLEI credential (hash only)."
            : "institution_id is not the hash of this LEI + credential."}
        </span>
      </div>
    </details>
  );
}

function Simulator({ state }: { state: PolicyState }) {
  const [amount, setAmount] = useState("5");
  const [accredited, setAccredited] = useState(true);
  const [withCommitment, setWithCommitment] = useState(false);
  const [toBlocked, setToBlocked] = useState(false);
  const lovelace = BigInt(Math.max(0, Math.round(Number(amount || 0) * 1_000_000)));
  const verdict = precheck(state.policy, DEPLOYMENT.spendingLimit, {
    lovelace,
    operatorKeyHash: accredited ? (state.policy.operators[0] ?? "") : "00".repeat(28),
    commitment: withCommitment ? "00".repeat(32) : undefined,
    recipientCredential: toBlocked ? (state.policy.blocked[0] ?? "") : undefined,
  });
  return (
    <section className="card">
      <h2>Agent asks: may I pay?</h2>
      <p className="muted small">
        The same rules the validators run, so the agent knows why before it builds. The chain stays the judge.
      </p>
      <label>
        Amount (ADA)
        <input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="row">
        <input type="checkbox" checked={accredited} onChange={(e) => setAccredited(e.target.checked)} />
        Co-signed by an accredited operator
      </label>
      <label className="row">
        <input type="checkbox" checked={withCommitment} onChange={(e) => setWithCommitment(e.target.checked)} />
        Travel Rule commitment attached
      </label>
      {state.policy.blocked.length > 0 && (
        <label className="row">
          <input type="checkbox" checked={toBlocked} onChange={(e) => setToBlocked(e.target.checked)} />
          Recipient is on the block list
        </label>
      )}
      <div className={`verdict ${verdict.ok ? "good" : "bad"}`}>
        {verdict.ok ? (
          <>
            <strong>Approved</strong>
            <span>
              Outflow {ada(lovelace + state.policy.feeLovelace)} incl. operator fee {ada(state.policy.feeLovelace)}.
            </span>
          </>
        ) : (
          <>
            <strong>Refused: {REASONS[verdict.reason].title}</strong>
            <span>{REASONS[verdict.reason].rule}</span>
          </>
        )}
      </div>
    </section>
  );
}

function Deposit({ account, onDone }: { account: Account; onDone: () => void }) {
  const wallets = useMemo(() => BrowserWallet.getInstalledWallets(), []);
  const [amount, setAmount] = useState("10");
  const [status, setStatus] = useState<string | null>(null);
  const deposit = async (name: string) => {
    try {
      setStatus("Connecting…");
      const wallet = await BrowserWallet.enable(name);
      const acc = new Account({ provider: provider!, wallet, network: NETWORK }, account.deployment);
      setStatus("Building…");
      const lovelace = BigInt(Math.round(Number(amount) * 1_000_000));
      const built = await acc.deposit(lovelace);
      setStatus("Sign in your wallet…");
      await built.sign({ signers: [wallet] });
      await built.submit();
      setStatus(`Submitted ${built.txHash}`);
      setTimeout(onDone, 30_000);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="card">
      <h2>Fund the account</h2>
      <p className="muted small">
        Anyone can deposit (no depositor scripts). Spending needs the agent, the operator and the policy.
      </p>
      <label>
        Amount (ADA)
        <input type="number" min="2" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      {wallets.length === 0 ? (
        <p className="muted small">No CIP-30 wallet found. Install Lace or Eternl and switch it to preprod.</p>
      ) : (
        <div className="buttons">
          {wallets.map((w) => (
            <button key={w.id} onClick={() => deposit(w.id)}>
              <img src={w.icon} alt="" /> Deposit with {w.name}
            </button>
          ))}
        </div>
      )}
      {status && <p className="mono small">{status}</p>}
    </section>
  );
}

type Pending = {
  txHash: string;
  summary: string;
  operatorAddress: string;
  createdAt: string;
  gamechangerUrl: string;
};

// Payments the agent half-signed with `pay … --gamechanger <operator>`.
const PENDING = Object.values(
  import.meta.glob("../../off-chain/pending/*.json", { eager: true, import: "default" }),
) as Pending[];

function Approvals() {
  const [cbor, setCbor] = useState("");
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const makeLink = async () => {
    try {
      setError(null);
      const tx = cbor.trim();
      if (!/^[0-9a-f]+$/i.test(tx)) throw new Error("Paste the transaction CBOR as hex");
      setUrl(await operatorApprovalUrl(tx, "Payment from a DPO2U account, half-signed by the agent", "preprod"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="card">
      <h2>Operator approvals (GameChanger)</h2>
      <p className="muted small">
        The agent half-signs; the operator signs and submits from its GameChanger wallet with one link, no extension
        and no backend. The wallet's key must be an accredited operator in the policy.
      </p>
      {PENDING.length > 0 && (
        <ul className="txs">
          {PENDING.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((p) => (
            <li key={p.txHash}>
              <span className="small">{p.summary}</span>
              <a className="button" href={p.gamechangerUrl} target="_blank" rel="noreferrer">
                Approve in GameChanger
              </a>
            </li>
          ))}
        </ul>
      )}
      <label>
        Or paste a half-signed transaction (CBOR hex)
        <textarea rows={3} value={cbor} onChange={(e) => setCbor(e.target.value)} />
      </label>
      <div className="buttons">
        <button onClick={makeLink}>Make approval link</button>
        {url && (
          <a className="button" href={url} target="_blank" rel="noreferrer">
            Approve in GameChanger
          </a>
        )}
      </div>
      {error && <p className="small" style={{ color: "var(--bad)" }}>{error}</p>}
    </section>
  );
}

/** Hosted build: the visitor pastes a Blockfrost preprod project id or a Demeter key; it stays in localStorage. */
function KeyForm() {
  const [key, setKey] = useState("");
  return (
    <form
      className="keyform"
      onSubmit={(e) => {
        e.preventDefault();
        if (!key.trim()) return;
        localStorage.setItem(STORED_KEY, key.trim());
        location.reload();
      }}
    >
      <p>
        On the hosted page, paste a Blockfrost <b>preprod</b> project id (<code>preprod…</code>, free at blockfrost.io)
        or a Demeter Blockfrost-preprod key. It stays in this browser only.
      </p>
      <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="preprod... or dmtr key" />
      <button type="submit">Read the chain</button>
    </form>
  );
}
