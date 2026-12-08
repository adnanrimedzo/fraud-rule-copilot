import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { generateTransactions, loadTransactions } from "../../src/data/seed.ts";
import { CURRENT_RULES, evaluate, validateRule } from "../../src/engine/rules.ts";
import type { PlantedPattern, Transaction } from "../../src/data/types.ts";

const txs = generateTransactions();
const byPattern = (p: PlantedPattern): Transaction[] => txs.filter((t) => t.planted_pattern === p);
const caught = (list: Transaction[]): number =>
  list.filter((t) => evaluate(t, CURRENT_RULES).outcome !== "approve").length;

// Golden values: evals, chips and DESIGN.md reference these. A change here means re-checking all three.
const GOLDEN_SHA256 = "302bd8eea8006576c82d45b4a4fc64fcadeffeaf08611577357cb792c2a15a56";
test("generation matches the pinned golden dataset", () => {
  const counts = Object.fromEntries(
    [...Map.groupBy(txs, (t) => t.planted_pattern ?? "none")].map(([k, v]) => [k, v.length]),
  );
  assert.deepEqual(
    { total: txs.length, fraud: txs.filter((t) => t.is_fraud).length, ...counts },
    { total: 19_994, fraud: 284, none: 19_280, card_testing: 153, account_takeover: 60, gift_card_burst: 71, frequent_traveller: 430 },
  );
  assert.equal(createHash("sha256").update(JSON.stringify(txs)).digest("hex"), GOLDEN_SHA256);
});

test("IDs do not reveal ground truth", () => {
  const idShape = (t: Transaction) => [t.customer_id.replace(/\d+/g, "N"), t.card_id.replace(/\d+/g, "N")].join("|");
  const fraudShapes = new Set(txs.filter((t) => t.is_fraud).map(idShape));
  const legitShapes = new Set(txs.filter((t) => !t.is_fraud).map(idShape));
  for (const shape of fraudShapes) assert.ok(legitShapes.has(shape), `ID shape ${shape} only occurs on fraud`);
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

  // The validated Rule is rebuilt: no caller keys survive, and it cannot reuse a live Rule's id.
  const rebuilt = validateRule({
    id: "R1",
    junk: 1,
    action: "review",
    conditions: [{ field: "ip_country", op: "in", value: ["ES", "TR"], extra: "x" }],
  });
  assert.deepEqual(rebuilt, {
    ok: true,
    rule: { id: "candidate", name: "candidate", action: "review", conditions: [{ field: "ip_country", op: "in", value: ["ES", "TR"] }] },
  });

  const cases: [unknown, RegExp][] = [
    [{ action: "block", conditions: [] }, /at least one condition/],
    [{ action: "ban", conditions: [{ field: "amount_eur", op: "gt", value: 1 }] }, /action/],
    [{ action: "block", conditions: [{ field: "zip", op: "eq", value: "x" }] }, /unknown field "zip"/],
    [{ action: "block", conditions: [{ field: "amount_eur", op: "in", value: [1] }] }, /op "in" is not valid/],
    [{ action: "block", conditions: [{ field: "amount_eur", op: "gt", value: "1" }] }, /number/],
    [{ action: "block", conditions: [{ field: "category", op: "eq", value: "pharmacy" }] }, /pharmacy.*electronics/],
    [{ action: "block", conditions: [{ field: "ip_country", op: "eq", value: "ZZ" }] }, /ZZ.*ES/],
    [{ action: "block", conditions: [{ field: "constructor", op: "eq", value: 1 }] }, /unknown field "constructor"/],
    [{ action: "block", conditions: [{ field: "__proto__", op: "eq", value: 1 }] }, /unknown field "__proto__"/],
    [{ action: "block", conditions: [{ field: "toString", op: "eq", value: 1 }] }, /unknown field "toString"/],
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

test("evaluate: block beats review, and neq / in work on countries", () => {
  const tx = txs.find((t) => t.country_mismatch && t.card_country === "ES")!;
  const rule = (id: string, action: "review" | "block", field: "ip_country" | "card_country", op: "neq" | "in", value: string | string[]) =>
    ({ id, name: id, action, conditions: [{ field, op, value }] });
  const both = evaluate(tx, [rule("a", "review", "ip_country", "neq", "ES"), rule("b", "block", "card_country", "in", ["ES"])]);
  assert.equal(both.outcome, "block");
  assert.deepEqual(both.fired.map((f) => f.rule_id), ["a", "b"]);
  assert.equal(evaluate(tx, [rule("c", "block", "card_country", "neq", "ES")]).outcome, "approve");
});

test("loadTransactions returns the generator's data, frozen", () => {
  const loaded = loadTransactions();
  assert.deepEqual(loaded, txs);
  assert.ok(Object.isFrozen(loaded) && Object.isFrozen(loaded[0]));
});
