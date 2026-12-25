import { defineConfig } from "vitest/config";
import path from "node:path";

const rootDir = import.meta.dirname;

/**
 * Live tests talk to a real mailbox and a real model, so they are a separate
 * suite: `pnpm test` never runs them, `pnpm test:live` runs only them.
 * Selecting by env var rather than a CLI glob avoids the shell expanding the
 * pattern and silently turning it into an include filter.
 */
const live = process.env.MAILSORT_LIVE === "1";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "src"),
      // Node-only guard rail from Next; a no-op under the test runner.
      "server-only": path.resolve(rootDir, "tests/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    include: live ? ["tests/live/**/*.test.ts"] : ["tests/**/*.test.ts"],
    exclude: live ? [] : ["**/node_modules/**", "tests/live/**"],
    // A crashed live run must not leave a fixture account behind in the same
    // auth table the real users live in.
    globalSetup: live ? ["tests/live/global-teardown.ts"] : [],
  },
});
