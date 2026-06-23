import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@whatsapp-analyzer/core/constants": fileURLToPath(new URL("./packages/core/src/constants.ts", import.meta.url)),
      "@whatsapp-analyzer/core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
    },
  },
  test: {
    exclude: ["**/node_modules/**", "**/dist/**", "**/.nx/**", "**/.git/**"],
    hookTimeout: 20_000,
    testTimeout: 20_000,
  },
});
