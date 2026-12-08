import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// CLAUDE.md: never commit .env (secrets) or data/transactions.json (generated from a fixed seed).
test("secrets and generated data are git-ignored", () => {
  for (const path of [".env", "data/transactions.json"]) {
    const out = execFileSync("git", ["check-ignore", path], { encoding: "utf8" }).trim();
    assert.equal(out, path);
  }
});
