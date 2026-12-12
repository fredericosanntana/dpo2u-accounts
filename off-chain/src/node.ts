import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { type AccountDeployment, chainTime } from "./accounts.js";

// Node-only helpers: configuration from the environment, the deployment file,
// and a provider + wallets. Frontends import the package root instead.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// How this project reaches the chain, driven by the shared ../.env (the
// cardano-init connection seam) and the gitignored .env.local:
//   • INDEXER_URL set          → a local devnet (Yaci DevKit), no key needed;
//   • BLOCKFROST_PROJECT_ID    → Blockfrost;
//   • DEMETER_API_KEY          → Demeter's Blockfrost-compatible API;
//   • none of them             → Koios public tier (rate-limited, no key).
export type ChainProvider = BlockfrostProvider | YaciProvider | KoiosProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectIdOrUrl: string; apiKey?: string }
  | { kind: "koios"; network: Network };

export type Role = "institution" | "agent" | "operator";

export type AccountsEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonics: Partial<Record<Role, string[]>>;
};

const words = (s: string | undefined) => (s ?? "").trim().split(/\s+/).filter(Boolean);

/** Read ../.env, .env.local and .env without overriding process.env. */
export function loadEnv(envFiles = ["../.env", ".env.local", ".env"]): AccountsEnv {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  if (!(network in NETWORK_IDS)) {
    throw new Error("CARDANO_NETWORK must be one of preview | preprod | mainnet");
  }
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  const blockfrost = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  const demeter = (process.env.DEMETER_API_KEY ?? "").trim();
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else if (blockfrost) {
    provider = { kind: "blockfrost", projectIdOrUrl: blockfrost };
  } else if (demeter) {
    // Demeter ports: a host per network plus a key header (DEMETER_URL, e.g.
    // https://cardano-preprod.blockfrost-m1.dmtr.host), or the older form with
    // the key in the host name.
    const url = (process.env.DEMETER_URL ?? "").trim().replace(/\/+$/, "");
    provider = url
      ? { kind: "blockfrost", projectIdOrUrl: `${url}/api/v0`, apiKey: demeter }
      : {
          kind: "blockfrost",
          projectIdOrUrl: `https://${demeter}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`,
        };
  } else {
    provider = { kind: "koios", network };
  }
  const mnemonics: AccountsEnv["mnemonics"] = {};
  const inst = words(process.env.INSTITUTION_MNEMONIC ?? process.env.MNEMONIC);
  if (inst.length) mnemonics.institution = inst;
  const agent = words(process.env.AGENT_MNEMONIC);
  if (agent.length) mnemonics.agent = agent;
  const op = words(process.env.OPERATOR_MNEMONIC);
  if (op.length) mnemonics.operator = op;
  return { network, networkId: NETWORK_IDS[network], provider, mnemonics };
}

export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  if (config.kind === "koios") {
    const net = config.network === "mainnet" ? "api" : config.network;
    return new KoiosProvider(`https://${net}.koios.rest/api/v1`);
  }
  const provider = new BlockfrostProvider(config.projectIdOrUrl);
  if (config.apiKey) {
    // Mesh's URL mode sends no key; Demeter reads it from this header.
    const axios = (provider as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> } } })._axiosInstance;
    axios.defaults.headers["dmtr-api-key"] = config.apiKey;
  }
  return provider;
}

/**
 * The network to build for: a public network by name, or for a local devnet a
 * `customNetwork` whose slot clock is derived from the latest block.
 */
export async function resolveNetwork(
  env: Pick<AccountsEnv, "network" | "provider">,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store serves no genesis: keep 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/** A mnemonic-backed wallet on the shared provider (see ChainProvider). */
export async function walletFor(
  env: AccountsEnv,
  provider: ChainProvider,
  role: Role,
): Promise<MeshWallet> {
  const mnemonic = env.mnemonics[role];
  if (!mnemonic) {
    throw new Error(`${role.toUpperCase()}_MNEMONIC is not set (see .env.example)`);
  }
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic },
  });
  await wallet.init();
  return wallet;
}

/**
 * The deployment of the account on a network. It names only public chain data
 * (seed UTxOs, key hashes), so it is committed: deployments/<network>.json.
 */
export const deploymentFile = (network: Network | "devnet") => `deployments/${network}.json`;

/** The deployment name: "devnet" on a local devnet, else the network. */
export const deploymentName = (env: Pick<AccountsEnv, "network" | "provider">) =>
  env.provider.kind === "yaci" ? ("devnet" as const) : env.network;

export function loadDeployment(network: Network | "devnet"): AccountDeployment | null {
  const path = deploymentFile(network);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as AccountDeployment;
}

export function saveDeployment(network: Network | "devnet", d: AccountDeployment): void {
  const path = deploymentFile(network);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(d, null, 2)}\n`);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until a submitted tx's outputs are queryable. */
export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  timeoutMs = 300_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await wait(3000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/** Wait until the chain's latest block reaches `time` (POSIX ms). */
export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(3000);
  }
}

/** Fund an address from the devnet faucet (`ada` in ADA). No-op elsewhere. */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
