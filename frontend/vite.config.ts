import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

// The frontend reads the deployment from ../off-chain/deployments and its
// provider key from ./.env (VITE_DEMETER_URL / VITE_DEMETER_API_KEY).
export default defineConfig({
  plugins: [react(), wasm(), nodePolyfills()],
  // The off-chain package is linked from ../off-chain: use this app's copies.
  resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs", "@gamechanger-finance/gc", "buffer"] },
  base: "./",
  server: { port: 5173, fs: { allow: [".."] } },
  // @harmoniclabs/cbor has circular CommonJS requires: keep them lazy.
  build: { target: "esnext", commonjsOptions: { strictRequires: true } },
  optimizeDeps: { esbuildOptions: { target: "esnext" } },
});
