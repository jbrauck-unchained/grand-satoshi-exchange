import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    nodePolyfills({
      protocolImports: true,
    }),
    wasm(),
    react(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@components": path.resolve(__dirname, "./src/components"),
      "@hooks": path.resolve(__dirname, "./src/hooks"),
      "@stores": path.resolve(__dirname, "./src/stores"),
      "@utils": path.resolve(__dirname, "./src/utils"),
      "@types": path.resolve(__dirname, "./src/types"),
    },
  },
  server: {
    proxy: {
      // Bitcoin Core sends no CORS headers, so the browser can't call it
      // directly. Settings' default node URL, /bitcoind, comes through here.
      // SHRINCSNET's explorer and faucet send no CORS headers either.
      "/shrincsnet/api": {
        target:
          process.env.GSE_SHRINCSNET_EXPLORER ??
          "https://mempool.shrincsnet.com",
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/shrincsnet/, ""),
        // The explorer pushes address activity over /api/v1/ws.
        ws: true,
      },
      // shrincsnet.com's feed of recent P2MR transactions.
      "/shrincsnet/site": {
        target: process.env.GSE_SHRINCSNET_SITE ?? "https://shrincsnet.com",
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/shrincsnet\/site/, ""),
      },
      "/shrincsnet/faucet": {
        target:
          process.env.GSE_SHRINCSNET_FAUCET ?? "https://faucet.shrincsnet.com",
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/shrincsnet\/faucet/, ""),
      },
      // Ledger's Speculos emulator running SHRINCSNET's P2MR app.
      "/speculos": {
        target: process.env.GSE_SPECULOS_URL ?? "http://127.0.0.1:5050",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/speculos/, "") || "/",
        timeout: 0,
        proxyTimeout: 0,
      },
      "/bitcoind": {
        target: process.env.GSE_BITCOIND_URL ?? "http://127.0.0.1:18443",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/bitcoind/, "") || "/",
      },
    },
  },
  build: {
    target: "esnext",
    outDir: "build",
  },
  optimizeDeps: {
    exclude: ["@caravan/descriptors"],
  },
});
