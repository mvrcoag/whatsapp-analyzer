import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const apiProxyTarget = process.env.VITE_DEV_PROXY_TARGET ?? "http://localhost:3000";

export default defineConfig({
  root: "apps/web",
  plugins: [react(), tailwindcss()],
  envDir: "../..",
  resolve: {
    alias: {
      "@whatsapp-analyzer/core/constants": fileURLToPath(new URL("../../packages/core/src/constants.ts", import.meta.url)),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: ["localhost"],
    proxy: {
      "/api": apiProxyTarget,
      "/health": apiProxyTarget,
    },
  },
  build: { outDir: "../../dist/apps/web", emptyOutDir: true },
});
