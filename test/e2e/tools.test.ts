import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { RunContext } from "@openai/agents";
import { loadTransactions } from "../../src/data/seed.ts";
import { CURRENT_RULES, evaluate } from "../../src/engine/rules.ts";
import { makeTools } from "../../src/tools/index.ts";

// Every call goes through the SDK FunctionTool, as the agent runner would call it.
const txs = loadTransactions();
const tools = makeTools(txs);
const raw = async (name: string, args: string): Promise<unknown> => {
  const t = tools.find((x) => x.name === name);
  assert.ok(t, `no tool ${name}`);
  return t.invoke(new RunContext(), args);
};
const call = async (name: string, args: object) => (await raw(name, JSON.stringify(args))) as Record<string, unknown>;
const hashOf = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const before = { rules: hashOf(CURRENT_RULES), data: hashOf(txs) };

const ATO_RULE = {
  name: "ATO: new device abroad buying electronics",
  action: "block",
  conditions: [
    { field: "device_new", op: "eq", value: true },
    { field: "country_mismatch", op: "eq", value: true },
    { field: "category", op: "eq", value: "electronics" },
    { field: "amount_eur", op: "gt", value: 400 },
  ],
};

test("exactly four tools, each with a description", () => {
  assert.deepEqual(tools.map((t) => t.name).sort(), ["backtest_rule", "explain_transaction", "get_ruleset", "query_stats"]);
  for (const t of tools) assert.ok(t.description.length > 80, `${t.name} description too thin`);
});

test("get_ruleset lists R1-R4 in readable form", async () => {
  const out = await call("get_ruleset", {});
  const rules = out.rules as { id: string; when: string; action: string }[];
  assert.deepEqual(rules.map((r) => r.id), ["R1", "R2", "R3", "R4"]);
  assert.equal(rules[0]!.when, "txn_count_card_10m >= 3 AND amount_eur < 5");
});

test("explain_transaction shows which Conditions passed, and gates is_fraud", async () => {
  const blocked = txs.find((t) => evaluate(t, CURRENT_RULES).outcome === "block")!;
  const out = await call("explain_transaction", { id: blocked.id, include_outcome: false });
  assert.equal(out.decision, "block");
  const r1 = (out.rules as { id: string; fired: boolean; conditions: { pass: boolean }[] }[])[0]!;
  assert.equal(r1.id, "R1");
  assert.equal(r1.fired, true);
  assert.ok(r1.conditions.every((c) => c.pass));
  assert.ok(!JSON.stringify(out).includes("is_fraud"), "is_fraud leaked without include_outcome");

  const withOutcome = await call("explain_transaction", { id: blocked.id, include_outcome: true });
  assert.deepEqual(withOutcome.outcome, { is_fraud: true });
});

test("explain_transaction on an unknown id returns an actionable error", async () => {
  const out = await call("explain_transaction", { id: "tx_99999", include_outcome: false });
  assert.match(String(out.error), /tx_99999.*tx_00001.*tx_19994/);
});

test("query_stats totals match the data, and 'missed' is fraud CURRENT_RULES approves", async () => {
  const out = await call("query_stats", { group_by: "category", filters: [] });
  const total = out.total as { n: number; fraud: number; missed: number };
  assert.deepEqual(
    { n: total.n, fraud: total.fraud, missed: total.missed },
    { n: 19_994, fraud: 284, missed: 149 }, // 18 card testing + 60 takeover + 71 gift-card burst
  );
  const groups = out.groups as { key: string; n: number }[];
  assert.equal(groups.length, 7);
  assert.equal(groups.reduce((a, g) => a + g.n, 0), 19_994);
});

test("query_stats filters are validated like Rule Conditions", async () => {
  const ok = await call("query_stats", {
    group_by: "hour",
    filters: [{ field: "category", op: "eq", value: "gift_cards" }],
  });
  assert.ok((ok.total as { n: number }).n > 0);
  const bad = await call("query_stats", {
    group_by: "category",
    filters: [{ field: "category", op: "eq", value: "pharmacy" }],
  });
  assert.match(String((bad.errors as string[]).join(" ")), /pharmacy.*electronics/);
});

test("backtest_rule reports the delta against CURRENT_RULES (the incremental back-test)", async () => {
  const out = await call("backtest_rule", { rule: ATO_RULE });
  const delta = out.vs_current_rules as Record<string, number>;
  assert.equal(delta.extra_fraud_caught, 59);
  assert.equal(delta.good_customers_newly_blocked, 10);
  assert.equal(delta.good_txns_newly_reviewed, 0);
  assert.equal(delta.recall_before, 0.475);
  assert.equal(delta.recall_after, 0.683);
});

test("extra_fraud_caught counts only fraud the current Rules approve, matching the recall change", async () => {
  // Block every Transaction whose card country differs from its IP country (demo chip 5).
  const out = await call("backtest_rule", {
    rule: { name: "block card/IP country mismatch", action: "block", conditions: [{ field: "country_mismatch", op: "eq", value: true }] },
  });
  const d = out.vs_current_rules as Record<string, number>;
  assert.equal(d.extra_fraud_caught, Math.round((d.recall_after! - d.recall_before!) * 284));
  assert.equal(d.extra_fraud_caught, 69);
  assert.equal(d.fraud_upgraded_review_to_block, 22); // R4 already reviewed these
  assert.equal(d.good_customers_newly_blocked, 380);
});

test("backtest_rule exposes a Rule that only duplicates an existing one", async () => {
  const dupe = {
    name: "copy of R1",
    action: "block",
    conditions: [
      { field: "txn_count_card_10m", op: "gte", value: 3 },
      { field: "amount_eur", op: "lt", value: 5 },
    ],
  };
  const out = await call("backtest_rule", { rule: dupe });
  const alone = out.alone as Record<string, number>;
  const delta = out.vs_current_rules as { extra_fraud_caught: number; already_caught_by: Record<string, number> };
  assert.equal(alone.precision, 1);
  assert.equal(delta.extra_fraud_caught, 0);
  assert.equal(delta.already_caught_by.R1, 113);
});

test("backtest_rule returns validation errors as data", async () => {
  const out = await call("backtest_rule", {
    rule: { name: "bad", action: "block", conditions: [{ field: "category", op: "eq", value: "pharmacy" }] },
  });
  assert.equal(out.error, "invalid rule");
  assert.match((out.errors as string[]).join(" "), /valid categories are/);
});

test("small cells are suppressed, so no single Transaction's label leaks", async () => {
  const tx = txs.find((t) => t.id === "tx_00014")!; // the only row with this amount at this hour
  const narrow = [
    { field: "amount_eur", op: "eq", value: tx.amount_eur },
    { field: "hour", op: "eq", value: tx.hour },
  ];
  const stats = await call("query_stats", { group_by: "category", filters: narrow });
  assert.deepEqual(stats.total, { n: 1, fraud: null, rate: null, missed: null, gmv: 73, suppressed: "fewer than 10 Transactions" });
  const bt = await call("backtest_rule", { rule: { name: "one row", action: "block", conditions: narrow } });
  assert.equal(bt.fires, 1);
  assert.match(String(bt.suppressed), /fewer than 10/);
  assert.ok(!("alone" in bt) && !("vs_current_rules" in bt), "label-derived metrics returned for a tiny Rule");
});

test("bad arguments come back as actionable errors from the SDK layer", async () => {
  const out = await raw("query_stats", JSON.stringify({ group_by: "zip_code", filters: [] }));
  assert.match(String(out), /^invalid arguments: .*group_by/s);
  assert.match(String(await raw("query_stats", "{not json")), /^invalid arguments/);
});

test("a bug inside a tool surfaces as an exception, not as an error string", async () => {
  const broken = makeTools(null as unknown as typeof txs); // every data access throws a TypeError
  const explain = broken.find((t) => t.name === "explain_transaction")!;
  await assert.rejects(explain.invoke(new RunContext(), JSON.stringify({ id: "tx_00001", include_outcome: false })), TypeError);
});

test("oversized inputs cannot blow up outputs", async () => {
  const dupes = await call("query_stats", {
    group_by: "category",
    filters: [{ field: "ip_country", op: "in", value: ["ES", "ES"] }],
  });
  assert.match((dupes.errors as string[]).join(" "), /^filters: .*duplicate/);
  const long = await call("backtest_rule", {
    rule: { name: "x".repeat(5_000), action: "review", conditions: [{ field: "amount_eur", op: "gt", value: 1000 }] },
  });
  assert.equal((long.rule as { name: string }).name.length, 80);
});

// Representative and worst-case calls, run here so this test stands alone.
const BATTERY: [string, object][] = [
  ["get_ruleset", {}],
  ["explain_transaction", { id: "tx_00471", include_outcome: false }],
  ["explain_transaction", { id: "tx_99999", include_outcome: false }],
  ...["category", "hour", "merchant_country", "ip_country", "card_country", "amount_band", "account_age_band", "card_age_band", "velocity_band", "decision", "device_new", "country_mismatch"].map(
    (group_by): [string, object] => ["query_stats", { group_by, filters: [] }],
  ),
  ["query_stats", { group_by: "hour", filters: [{ field: "category", op: "in", value: ["gift_cards", "electronics"] }] }],
  ["backtest_rule", { rule: ATO_RULE }],
  ["backtest_rule", { rule: { name: "y".repeat(5_000), action: "block", conditions: [{ field: "country_mismatch", op: "eq", value: true }] } }],
  ["backtest_rule", { rule: { name: "bad", action: "block", conditions: [{ field: "category", op: "eq", value: "pharmacy" }] } }],
];

test("invariants for every tool: <= 2 KB, no is_fraud unless asked, no planted_pattern, nothing mutated", async () => {
  for (const [name, args] of BATTERY) {
    const s = JSON.stringify(await call(name, args));
    assert.ok(s.length <= 2048, `${name} output of ${s.length} bytes`);
    assert.ok(!s.includes("is_fraud"), `${name} leaked is_fraud without include_outcome`);
    assert.ok(!/planted_pattern|card_testing|account_takeover|gift_card_burst|frequent_traveller/.test(s), `${name} leaked a label`);
  }
  assert.deepEqual({ rules: hashOf(CURRENT_RULES), data: hashOf(txs) }, before);
});

