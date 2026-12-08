import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateTransactions, loadTransactions } from "../../src/data/seed.ts";
import { CURRENT_RULES, evaluate, validateRule } from "../../src/engine/rules.ts";
import type { PlantedPattern, Transaction } from "../../src/data/types.ts";

const txs = generateTransactions();
const byPattern = (p: PlantedPattern): Transaction[] => txs.filter((t) => t.planted_pattern === p);
const caught = (list: Transaction[]): number =>
  list.filter((t) => evaluate(t, CURRENT_RULES).outcome !== "approve").length;

test("generation is deterministic for the fixed seed", () => {
  const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
  assert.equal(hash(generateTransactions()), hash(txs));
});

test("about 20k transactions over 28 days with 1-2% fraud", () => {
  assert.ok(txs.length > 19_000 && txs.length < 21_000, `count ${txs.length}`);
  const rate = txs.filter((t) => t.is_fraud).length / txs.length;
  assert.ok(rate > 0.01 && rate < 0.02, `fraud rate ${rate}`);
  const days = (Date.parse(txs.at(-1)!.ts) - Date.parse(txs[0]!.ts)) / 86_400_000;
  assert.ok(days > 27 && days <= 28, `span ${days} days`);
});

test("every planted pattern is present, and the decoy dwarfs account takeover", () => {
  for (const p of ["card_testing", "account_takeover", "gift_card_burst"] as const) {
    assert.ok(byPattern(p).length > 30, `${p}: ${byPattern(p).length}`);
    assert.ok(byPattern(p).every((t) => t.is_fraud), `${p} must be fraud`);
  }
  const decoy = byPattern("frequent_traveller");
  assert.ok(decoy.every((t) => !t.is_fraud && t.country_mismatch));
  assert.ok(decoy.length > 5 * byPattern("account_takeover").length, `decoy ${decoy.length}`);
});

test("CURRENT_RULES catches card testing but misses account takeover and gift-card bursts", () => {
  const attacks = Map.groupBy(byPattern("card_testing"), (t) => t.card_id);
  for (const [card, list] of attacks) {
    assert.ok(
      list.some((t) => evaluate(t, CURRENT_RULES).outcome === "block"),
      `card-testing attack on ${card} never blocked`,
    );
  }
  assert.ok(caught(byPattern("card_testing")) / byPattern("card_testing").length > 0.6);
  assert.equal(caught(byPattern("account_takeover")), 0);
  assert.equal(caught(byPattern("gift_card_burst")), 0);
});

test("every Decision outcome occurs, so the explain chips have examples", () => {
  const outcomes = new Set(txs.map((t) => evaluate(t, CURRENT_RULES).outcome));
  assert.deepEqual([...outcomes].sort(), ["approve", "block", "review"]);
});

test("validateRule accepts a good rule and returns errors as data for bad ones", () => {
  const good = validateRule({
    name: "ato electronics",
    action: "block",
    conditions: [
      { field: "device_new", op: "eq", value: true },
      { field: "category", op: "in", value: ["electronics"] },
      { field: "amount_eur", op: "gt", value: 400 },
    ],
  });
  assert.equal(good.ok, true);

  const cases: [unknown, RegExp][] = [
    [{ action: "block", conditions: [] }, /at least one condition/],
    [{ action: "ban", conditions: [{ field: "amount_eur", op: "gt", value: 1 }] }, /action/],
    [{ action: "block", conditions: [{ field: "zip", op: "eq", value: "x" }] }, /unknown field "zip"/],
    [{ action: "block", conditions: [{ field: "amount_eur", op: "in", value: [1] }] }, /op "in" is not valid/],
    [{ action: "block", conditions: [{ field: "amount_eur", op: "gt", value: "1" }] }, /number/],
    [{ action: "block", conditions: [{ field: "category", op: "eq", value: "pharmacy" }] }, /pharmacy.*electronics/],
    ["not a rule", /object/],
  ];
  for (const [input, message] of cases) {
    const result = validateRule(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    if (!result.ok) assert.match(result.errors.join("; "), message);
  }
});

test("CURRENT_RULES is frozen (tools are read-only)", () => {
  assert.throws(() => {
    (CURRENT_RULES as unknown as unknown[]).push({});
  });
  assert.throws(() => {
    (CURRENT_RULES[0]!.conditions as unknown as unknown[]).pop();
  });
});

test("loadTransactions generates the file when missing, then reads the same data", () => {
  const dir = mkdtempSync(join(tmpdir(), "frc-"));
  try {
    const path = join(dir, "transactions.json");
    const first = loadTransactions(path);
    assert.ok(existsSync(path));
    const second = loadTransactions(path);
    assert.equal(second.length, first.length);
    assert.deepEqual(second[123], first[123]);
    assert.ok(Object.isFrozen(second[0]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
