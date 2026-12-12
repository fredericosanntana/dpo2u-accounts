import type { IFetcher, ISubmitter } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// The on-chain blueprint, bundled at build time from ../blueprint/plutus.json
// (scripts/bundle-blueprint.mjs). No Node-only dependencies: safe in a browser.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/** The fields of a CIP-57 blueprint this library reads. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/**
 * Where transactions read the chain and are sent. Every Mesh provider is both.
 * Give a MeshWallet the same provider object: its UTxO reads are cached for
 * 10 s, and a submit clears that cache.
 */
export type ChainProvider = IFetcher & ISubmitter;

/** The compiled code of the validator whose title ends with `suffix`. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}
