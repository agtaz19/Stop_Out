import { defineConfig } from "vite";

const server = process.env.STOPOUT_SERVER ?? "http://localhost:8080";

export default defineConfig({
  esbuild: { jsx: "automatic", jsxImportSource: "preact" },
  build: { target: "es2022", outDir: "dist", sourcemap: true },
  server: {
    port: 5173,
    proxy: {
      "/api": server,
      "/healthz": server,
      "/socket.io": { target: server, ws: true },
    },
  },
});
