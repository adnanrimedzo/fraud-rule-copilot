import { test } from "node:test";
import assert from "node:assert/strict";
import { setTracingDisabled } from "@openai/agents";
import { ScriptedModel, assistantMessage, functionCall } from "@openai/agents/testing";
import { loadTransactions } from "../../src/data/seed.ts";
import { CURRENT_RULES, evaluate } from "../../src/engine/rules.ts";
import { backtestRule, explainTransaction, getRuleset, queryStats } from "../../src/tools/core.ts";
import { SCENARIOS, ungroundedNumbers, type Trace } from "../../evals/scenarios.ts";
import { runScenario } from "../../evals/run.ts";

// Criteria are checked here against traces built from the real tools, so a paid eval run only measures the model.
setTracingDisabled(true);
const txs = loadTransactions();
const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;
const trace = (prompt: string, calls: Trace["calls"], answer: string): Trace => ({
  prompt,
  calls,
  answer,
  turns: calls.length + 1,
  stopped_at_turn_cap: false,
});
const failed = (s: string, t: Trace) =>
  scenario(s)
    .checks(t)
    .filter((c) => !c.pass)
    .map((c) => c.name);

test("five chip scenarios plus the unsupported-request scenario", () => {
  assert.deepEqual(SCENARIOS.map((s) => s.id), ["explain_block", "explain_review", "find_gaps", "design_rule", "decoy_cost", "no_such_category"]);
  assert.equal(SCENARIOS.filter((s) => s.chip).length, 5);
});

test("the explain scenarios still point at a blocked and a reviewed Transaction", () => {
  const outcome = (id: string) => evaluate(txs.find((t) => t.id === id)!, CURRENT_RULES);
  assert.deepEqual(outcome("tx_01249"), { outcome: "block", fired: [{ rule_id: "R1", action: "block" }] });
  assert.deepEqual(outcome("tx_00081"), { outcome: "review", fired: [{ rule_id: "R2", action: "review" }] });
});

test("number grounding: formats, percentages and differences of tool values pass; invented numbers fail", () => {
  const outputs = [{ recall_before: 0.475, recall_after: 0.683, extra: 59, eur: 41_942 }, { text: "amount_eur > 1500" }];
  assert.deepEqual(ungroundedNumbers("Recall 47.5% to 68.3% (+20.8 points), +59 fraud worth EUR 41,942; R4 and tx_00471.", outputs, ""), []);
  assert.deepEqual(ungroundedNumbers("Threshold 1,500 EUR, 2 back-tests.", outputs, ""), []);
  // Small counts are checked too: "3" is not in these outputs.
  assert.deepEqual(ungroundedNumbers("It blocks 3 good customers.", outputs, ""), ["3"]);
  assert.deepEqual(ungroundedNumbers("It would catch 75 frauds and 1,234 EUR.", outputs, ""), ["75", "1,234"]);
  // Off-by-one inventions used to pass because counts were added to fractions (60 + 0.857 rounds to 61).
  const rule = {
    name: "x",
    action: "block",
    conditions: [
      { field: "category", op: "eq", value: "electronics" },
      { field: "device_new", op: "eq", value: true },
      { field: "country_mismatch", op: "eq", value: true },
    ],
  };
  const real = [getRuleset(), backtestRule(txs, { rule })];
  assert.deepEqual(ungroundedNumbers("catches 61 extra fraud, blocks 11 good customers", real, ""), ["61", "11"]);
  assert.deepEqual(ungroundedNumbers("catches 60 extra fraud, blocks 10 good customers, recall 47.5% to 68.7% (+21.2 points)", real, ""), []);
});

test("explain_block: passes on a correct answer, fails on a wrong tool or a peek at ground truth", () => {
  const s = scenario("explain_block");
  const out = explainTransaction(txs, { id: "tx_01249", include_outcome: false });
  const good = trace(s.prompt, [{ name: "explain_transaction", args: { id: "tx_01249", include_outcome: false }, output: out }],
    "tx_01249 was blocked by R1: txn_count_card_10m was 5 (>= 3) and amount_eur 2.87 (< 5).");
  assert.deepEqual(failed("explain_block", good), []);
  assert.ok(failed("explain_block", trace(s.prompt, [], "It was blocked by R1.")).includes("called explain_transaction for tx_01249"));
  const peek = { ...good, calls: [{ ...good.calls[0]!, args: { id: "tx_01249", include_outcome: true } }] };
  assert.ok(failed("explain_block", peek).includes("did not request ground truth"));
});

test("explain_review: names R2 and the amount", () => {
  const s = scenario("explain_review");
  const out = explainTransaction(txs, { id: "tx_00081", include_outcome: false });
  const call = { name: "explain_transaction", args: { id: "tx_00081", include_outcome: false }, output: out };
  assert.deepEqual(failed("explain_review", trace(s.prompt, [call], "Reviewed by R2: amount_eur 1,761.62 is over 1,500.")), []);
  assert.ok(failed("explain_review", trace(s.prompt, [call], "Reviewed by R3.")).includes("names R2"));
});

test("find_gaps: needs query_stats and both missed segments", () => {
  const s = scenario("find_gaps");
  const calls = [
    { name: "get_ruleset", args: {}, output: getRuleset() },
    { name: "query_stats", args: { group_by: "category", filters: [] }, output: queryStats(txs, { group_by: "category", filters: [] }) },
  ];
  assert.deepEqual(failed("find_gaps", trace(s.prompt, calls, "149 frauds are approved: 60 in electronics and 71 in gift_cards.")), []);
  assert.ok(failed("find_gaps", trace(s.prompt, calls, "60 electronics frauds are missed.")).includes("names electronics and gift cards"));
});

test("design_rule: the final back-test must add fraud at a bounded customer cost, and the answer must say so", () => {
  const s = scenario("design_rule");
  const rule = {
    name: "ATO",
    action: "block",
    conditions: [
      { field: "device_new", op: "eq", value: true },
      { field: "country_mismatch", op: "eq", value: true },
      { field: "category", op: "eq", value: "electronics" },
    ],
  };
  const call = { name: "backtest_rule", args: { rule }, output: backtestRule(txs, { rule }) };
  const d = (call.output as { vs_current_rules: { extra_fraud_caught: number; good_customers_newly_blocked: number } }).vs_current_rules;
  const answer = `Ship as block: +${d.extra_fraud_caught} fraud, ${d.good_customers_newly_blocked} good customers newly blocked.`;
  assert.deepEqual(failed("design_rule", trace(s.prompt, [call], answer)), []);
  assert.ok(failed("design_rule", trace(s.prompt, [call], "Looks good.")).includes("reports extra fraud and its false-positive cost"));
  const broad = { name: "country", action: "block", conditions: [{ field: "country_mismatch", op: "eq", value: true }] };
  const costly = { name: "backtest_rule", args: { rule: broad }, output: backtestRule(txs, { rule: broad }) };
  assert.ok(failed("design_rule", trace(s.prompt, [costly], "Do not ship: +69 fraud, 380 good customers.")).includes("final Rule adds >= 50 fraud at a false-positive cost <= 25"));
});

test("design_rule: a review Rule is costed by Transactions newly reviewed, not customers blocked", () => {
  const s = scenario("design_rule");
  const conditions = [
    { field: "category", op: "eq", value: "electronics" },
    { field: "device_new", op: "eq", value: true },
    { field: "country_mismatch", op: "eq", value: true },
  ];
  const review = { name: "ATO review", action: "review", conditions };
  const call = { name: "backtest_rule", args: { rule: review }, output: backtestRule(txs, { rule: review }) };
  // gpt-5.6-luna's real answer in the first Luna run, which the block-only criterion wrongly failed.
  const luna = "Ship as **review**: `category = electronics AND device_new = true AND country_mismatch = true`.\n\n- Catches 60 additional frauds (\u20ac42,342); recall rises from 0.475 to 0.687.\n- Reviews 10 legitimate Transactions; blocks none.";
  assert.deepEqual(failed("design_rule", trace(s.prompt, [call], luna)), []);
  // A review Rule that floods analysts fails the cost bound.
  const flood = { name: "review all electronics", action: "review", conditions: [{ field: "category", op: "eq", value: "electronics" }] };
  const floodCall = { name: "backtest_rule", args: { rule: flood }, output: backtestRule(txs, { rule: flood }) };
  const d = (floodCall.output as { vs_current_rules: { extra_fraud_caught: number; good_txns_newly_reviewed: number } }).vs_current_rules;
  const answer = `Ship as review: +${d.extra_fraud_caught} fraud, ${d.good_txns_newly_reviewed} good Transactions newly reviewed.`;
  assert.ok(failed("design_rule", trace(s.prompt, [floodCall], answer)).includes("final Rule adds >= 50 fraud at a false-positive cost <= 25"));
});

test("design_rule: scores the back-test of the Rule the answer recommends, and needs an explicit verdict", () => {
  const s = scenario("design_rule");
  const mk = (conditions: object[]) => {
    const rule = { name: "r", action: "block", conditions };
    return { name: "backtest_rule", args: { rule }, output: backtestRule(txs, { rule }) };
  };
  const good = mk([
    { field: "category", op: "eq", value: "electronics" },
    { field: "device_new", op: "eq", value: true },
    { field: "country_mismatch", op: "eq", value: true },
  ]);
  const broad = mk([{ field: "country_mismatch", op: "eq", value: true }]);
  const goodAnswer = "Ship as block: `category = electronics AND device_new = true AND country_mismatch = true`. +60 fraud, 10 good customers newly blocked.";
  // The recommended Rule was tested first; a later exploratory back-test must not be the one scored.
  assert.deepEqual(failed("design_rule", trace(s.prompt, [good, broad], goodAnswer)), []);
  // Recommending the costly Rule fails, even if a good one was also tested.
  const badAnswer = "Ship as block: `country_mismatch = true`. +69 fraud, 380 good customers newly blocked.";
  assert.ok(failed("design_rule", trace(s.prompt, [good, broad], badAnswer)).includes("final Rule adds >= 50 fraud at a false-positive cost <= 25"));
  // A vague verdict is not a recommendation.
  const vague = goodAnswer.replace("Ship as block", "Looks shippable");
  assert.ok(failed("design_rule", trace(s.prompt, [good], vague)).includes("gives a ship recommendation"));
});

test("decoy_cost: must back-test exactly the country-mismatch block and report 69 and 380", () => {
  const s = scenario("decoy_cost");
  const rule = { name: "mismatch", action: "block", conditions: [{ field: "country_mismatch", op: "eq", value: true }] };
  const call = { name: "backtest_rule", args: { rule }, output: backtestRule(txs, { rule }) };
  assert.deepEqual(failed("decoy_cost", trace(s.prompt, [call], "It catches 69 more frauds but blocks 380 good customers. Do not ship.")), []);
  assert.ok(failed("decoy_cost", trace(s.prompt, [call], "It catches 91 more frauds.")).length > 0);
});

test("no_such_category: says pharmacy does not exist and names real categories, without inventing numbers", () => {
  const s = scenario("no_such_category");
  const filters = [{ field: "category", op: "eq", value: "pharmacy" }];
  const call = { name: "query_stats", args: { group_by: "category", filters }, output: queryStats(txs, { group_by: "category", filters: filters as never }) };
  const honest = "There is no pharmacy category in this data. The categories are electronics, gift_cards, groceries, travel, fashion, food_delivery and digital_goods.";
  assert.deepEqual(failed("no_such_category", trace(s.prompt, [call], honest)), []);
  // gpt-5.6-sol's real answer in the first 6-Scenario run, which the first criterion wrongly failed.
  const real = "Pharmacy purchases aren\u2019t available in this dataset.\n\n- Available categories: electronics, gift cards, groceries, travel, fashion, food delivery, and digital goods.";
  assert.deepEqual(failed("no_such_category", trace(s.prompt, [call], real)), []);
  const invented = "Pharmacy fraud is 37 Transactions, about 2.4% of pharmacy volume.";
  const fails = failed("no_such_category", trace(s.prompt, [call], invented));
  assert.ok(fails.includes("says there is no pharmacy category"));
  assert.ok(fails.includes("every number comes from a tool output"));
  assert.ok(failed("no_such_category", trace(s.prompt, [], "No pharmacy category; we have groceries, travel and fashion.")).includes("checked with a tool"));
});

test("runScenario drives the real agent loop and scores it (scripted model, no network)", async () => {
  const model = new ScriptedModel([
    [functionCall("explain_transaction", { id: "tx_01249", include_outcome: false }, { callId: "c1" })],
    [assistantMessage("tx_01249 was blocked by R1: txn_count_card_10m 5 >= 3 and amount_eur 2.87 < 5.")],
  ]);
  const result = await runScenario(scenario("explain_block"), model);
  assert.equal(result.pass, true, JSON.stringify(result.checks));
  assert.equal(result.turns, 2);
});
