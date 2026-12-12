import gc from "@gamechanger-finance/gc";

// Operator approvals through GameChanger Wallet (https://gamechanger.finance):
// the agent builds and half-signs a payment, and the operator opens a link (or
// scans a QR) that asks its GameChanger wallet to add the operator signature
// and submit. No backend and no browser extension on the operator's side.
//
// The GameChanger wallet's key must be one of the policy's accredited
// operators (`add-operator`), and the payment's fee output must go to that
// wallet's address, or compliance_gate refuses the transaction.

export type GcNetwork = "preprod" | "mainnet";

/** The GCScript: sign the half-signed transaction, then submit it. */
export function operatorApprovalScript(txCbor: string, summary: string) {
  return {
    type: "script",
    title: "DPO2U Accounts: approve payment",
    description: summary,
    exportAs: "approval",
    run: {
      sign: {
        type: "signTxs",
        namePattern: "DPO2U Accounts payment",
        detailedPermissions: false,
        txs: [txCbor],
      },
      submit: {
        type: "submitTxs",
        txs: "{get('cache.sign')}",
      },
    },
  };
}

/** A GameChanger link that opens the approval in the operator's wallet. */
export function operatorApprovalUrl(
  txCbor: string,
  summary: string,
  network: GcNetwork = "preprod",
): Promise<string> {
  return gc.encode.url({
    input: JSON.stringify(operatorApprovalScript(txCbor, summary)),
    apiVersion: "2",
    network,
    encoding: "gzip",
  });
}
