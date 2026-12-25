import { defineConfig } from "vitest/config";
import path from "node:path";

const live = process.env.IMAP_LIVE === "1";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "../../src") },
  },
  test: {
    environment: "node",
    include: live ? ["test/live/**/*.test.ts"] : ["test/**/*.test.ts"],
    exclude: live ? [] : ["**/node_modules/**", "test/live/**"],
  },
});
