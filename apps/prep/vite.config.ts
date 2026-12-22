import { defineConfig } from "vite";

/**
 * The prep kit builds to one HTML file that opens from disk with no
 * network: fonts and every asset are inlined (scripts/build.ts then folds
 * the script and stylesheet into the page).
 */
export default defineConfig({
  base: "./",
  esbuild: { jsx: "automatic", jsxImportSource: "preact" },
  build: { target: "es2022", outDir: "dist", assetsInlineLimit: 100_000_000, cssCodeSplit: false, modulePreload: false, sourcemap: false },
  server: { port: 5174 },
});
