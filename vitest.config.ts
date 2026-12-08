import { defineConfig } from "vitest/config";

// Only the DeepEval eval files run under Vitest (via `npx deepeval test run`); the rest of the suite is node:test.
export default defineConfig({
  test: {
    root: ".",
    include: ["evals/**/*.test.ts"],
    testTimeout: 180_000,
    setupFiles: ["deepeval/vitest"],
  },
});
