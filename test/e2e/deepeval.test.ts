import { test } from "node:test";
import assert from "node:assert/strict";
import { ToolCorrectnessMetric } from "deepeval/metrics";
import { loadTransactions } from "../../src/data/seed.ts";
import { explainTransaction, queryStats } from "../../src/tools/core.ts";
import { SCENARIOS, type Trace } from "../../evals/scenarios.ts";
import { ScenarioCriteriaMetric, metricsFor, toTestCase } from "../../evals/deepeval.ts";

// deepeval wiring, checked for free: both metrics are deterministic and need no judge model.
const txs = loadTransactions();
const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;
const explainTrace = (answer: string): Trace => ({
  prompt: "Why was tx_01249 blocked?",
  calls: [
    {
      name: "explain_transaction",
      args: { id: "tx_01249", include_outcome: false },
      output: explainTransaction(txs, { id: "tx_01249", include_outcome: false }),
    },
  ],
  answer,
  turns: 2,
  stopped_at_turn_cap: false,
});

test("every Scenario names the tools it expects", () => {
  for (const s of SCENARIOS) assert.ok(s.expectedTools.length > 0, `${s.id} has no expected tools`);
});

test("a trace becomes a deepeval LLMTestCase with the tools called", () => {
  const tc = toTestCase(scenario("explain_block"), explainTrace("Blocked by R1."));
  assert.equal(tc.input, "Why was tx_01249 blocked?");
  assert.equal(tc.actualOutput, "Blocked by R1.");
  assert.deepEqual(tc.toolsCalled?.map((t) => t.name), ["explain_transaction"]);
  assert.deepEqual(tc.toolsCalled?.[0]?.inputParameters, { id: "tx_01249", include_outcome: false });
  assert.deepEqual(tc.expectedTools?.map((t) => t.name), ["explain_transaction"]);
});

test("ScenarioCriteriaMetric passes a correct answer and fails a wrong one with a reason", async () => {
  const s = scenario("explain_block");
  const good = explainTrace("tx_01249 was blocked by R1: txn_count_card_10m 5 and amount_eur 2.87.");
  const ok = new ScenarioCriteriaMetric(s, good);
  assert.equal(await ok.measure(toTestCase(s, good)), 1);
  assert.equal(ok.isSuccessful(), true);

  const bad = explainTrace("tx_01249 was blocked by R3 for 999 EUR.");
  const no = new ScenarioCriteriaMetric(s, bad);
  const score = await no.measure(toTestCase(s, bad));
  assert.ok(score < 1);
  assert.equal(no.isSuccessful(), false);
  assert.match(String(no.reason), /names R1/);
  assert.match(String(no.reason), /every number comes from a tool output/);
});

test("deepeval's ToolCorrectnessMetric scores the expected tools without a judge model", async () => {
  const s = scenario("no_such_category");
  const filters = [{ field: "category" as const, op: "eq" as const, value: "pharmacy" }];
  const trace: Trace = {
    prompt: s.prompt,
    calls: [{ name: "query_stats", args: { group_by: "category", filters }, output: queryStats(txs, { group_by: "category", filters }) }],
    answer: "There is no pharmacy category.",
    turns: 2,
    stopped_at_turn_cap: false,
  };
  const [, tools] = metricsFor(s, trace);
  assert.ok(tools instanceof ToolCorrectnessMetric);
  assert.equal(await tools.measure(toTestCase(s, trace)), 1);
  const none = { ...trace, calls: [] };
  assert.equal(await tools.measure(toTestCase(s, none)), 0);
});
