import { BlockfrostProvider } from "@meshsdk/core";
import { Account, type AccountDeployment } from "dpo2u-accounts-off-chain";

import deployment from "../../off-chain/deployments/preprod.json";

export const NETWORK = "preprod" as const;
export const DEPLOYMENT = deployment as AccountDeployment;

const env = import.meta.env;
const demeterUrl = (env.VITE_DEMETER_URL ?? "").replace(/\/+$/, "");
const demeterKey = env.VITE_DEMETER_API_KEY ?? "";
const blockfrostId = env.VITE_BLOCKFROST_PROJECT_ID ?? "";

export const providerConfigured = Boolean(blockfrostId || (demeterUrl && demeterKey));

/** A Blockfrost-compatible provider: a Blockfrost project id, or a Demeter port. */
export function makeProvider(): BlockfrostProvider {
  if (blockfrostId) return new BlockfrostProvider(blockfrostId);
  const p = new BlockfrostProvider(`${demeterUrl}/api/v0`);
  (p as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> } } })
    ._axiosInstance.defaults.headers["dmtr-api-key"] = demeterKey;
  return p;
}

export const provider = providerConfigured ? makeProvider() : null;

/** Read-only view of the account (no wallet needed to read). */
export const readAccount = () =>
  new Account({ provider: provider!, wallet: undefined as never, network: NETWORK }, DEPLOYMENT);

export const explorer = (kind: "address" | "transaction" | "tokenPolicy", id: string) =>
  `https://preprod.cardanoscan.io/${kind}/${id}`;

export const ada = (lovelace: bigint | number) =>
  `${(Number(lovelace) / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 2 })} ₳`;
