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
const outputs: string[] = [];
const call = async (name: string, args: object): Promise<Record<string, unknown>> => {
  const t = tools.find((x) => x.name === name);
  assert.ok(t, `no tool ${name}`);
  const out = await t.invoke(new RunContext(), JSON.stringify(args));
  outputs.push(JSON.stringify(out));
  return out as unknown as Record<string, unknown>;
};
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

test("invariants across every call above: <= 2 KB, no planted_pattern, nothing mutated", async () => {
  // Widest groupings, to bound output size.
  for (const group_by of ["hour", "merchant_country", "ip_country", "amount_band", "decision"]) {
    await call("query_stats", { group_by, filters: [] });
  }
  for (const s of outputs) {
    assert.ok(s.length <= 2048, `output of ${s.length} bytes: ${s.slice(0, 80)}`);
    assert.ok(!/planted_pattern|card_testing|account_takeover|gift_card_burst|frequent_traveller/.test(s), "ground-truth label leaked");
  }
  assert.deepEqual({ rules: hashOf(CURRENT_RULES), data: hashOf(txs) }, before);
});
