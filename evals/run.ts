// npm run eval [-- --model <id>]: runs every Scenario against a real model, scores it, and records the
// result per model in evals/results.json, printing what changed since the previous run of that model.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Model } from "@openai/agents";
import { runAgent } from "../src/agent.ts";
import { SCENARIOS, type Check, type Scenario, type Trace } from "./scenarios.ts";

const RESULTS = "evals/results.json";
const SCENARIO_TIMEOUT_MS = 180_000;

export interface ScenarioResult {
  id: string;
  pass: boolean;
  checks: Check[];
  turns: number;
  tool_calls: string[];
  answer: string;
  ms: number;
  error?: string;
}

// Runs one Scenario prompt through the real agent and records what it did. Errors propagate.
export const traceScenario = async (scenario: Scenario, model: string | Model): Promise<Trace> => {
  const trace: Trace = { prompt: scenario.prompt, calls: [], answer: "", turns: 0, stopped_at_turn_cap: false };
  const ids: string[] = []; // call ids, parallel to trace.calls, to pair each output with its call
  for await (const e of runAgent(scenario.prompt, { model, signal: AbortSignal.timeout(SCENARIO_TIMEOUT_MS) })) {
    if (e.type === "tool_call") {
      ids.push(e.id);
      trace.calls.push({ name: e.name, args: JSON.parse(e.arguments), output: undefined });
    } else if (e.type === "tool_output") {
      const call = trace.calls[ids.indexOf(e.id)];
      if (call) call.output = e.output;
    } else if (e.type === "done") {
      trace.answer = e.output;
      trace.turns = e.turns;
      trace.stopped_at_turn_cap = e.stopped_at_turn_cap;
    }
  }
  return trace;
};

export const runScenario = async (scenario: Scenario, model: string | Model): Promise<ScenarioResult> => {
  const started = Date.now();
  let trace: Trace;
  try {
    trace = await traceScenario(scenario, model);
  } catch (error) {
    // A failed run is a failed Scenario, recorded with its reason; the other Scenarios still run.
    const message = error instanceof Error ? error.message : String(error);
    return { id: scenario.id, pass: false, checks: [], turns: 0, tool_calls: [], answer: "", ms: Date.now() - started, error: message };
  }
  const checks = scenario.checks(trace);
  return {
    id: scenario.id,
    pass: checks.every((c) => c.pass),
    checks,
    turns: trace.turns,
    tool_calls: trace.calls.map((c) => c.name),
    answer: trace.answer,
    ms: Date.now() - started,
  };
};

const main = async () => {
  const flag = process.argv.indexOf("--model");
  const model = flag > -1 ? process.argv[flag + 1] : process.env.OPENAI_MODEL;
  if (!model) {
    console.log("OPENAI_MODEL is not set and no --model given.");
    return 1;
  }
  const all: Record<string, { run_at: string; passed: number; total: number; scenarios: ScenarioResult[] }> =
    existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, "utf8")) : {};
  const previous = all[model];

  const results: ScenarioResult[] = [];
  for (const scenario of SCENARIOS) {
    const r = await runScenario(scenario, model);
    results.push(r);
    const was = previous?.scenarios.find((p) => p.id === r.id)?.pass;
    const change = was === undefined || was === r.pass ? "" : was ? "  (was PASS)" : "  (was FAIL)";
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id.padEnd(15)} ${String(r.turns).padStart(2)} turns ${(r.ms / 1000).toFixed(1).padStart(5)}s  ${r.tool_calls.join(", ")}${change}`);
    if (r.error) console.log(`      error: ${r.error}`);
    for (const c of r.checks.filter((c) => !c.pass)) console.log(`      x ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${model}: ${passed}/${results.length} passed${previous ? ` (previous run: ${previous.passed}/${previous.total})` : ""}`);
  all[model] = { run_at: new Date().toISOString(), passed, total: results.length, scenarios: results };
  writeFileSync(RESULTS, `${JSON.stringify(all, null, 2)}\n`);
  return passed === results.length ? 0 : 1;
};

if (import.meta.filename === process.argv[1]) process.exitCode = await main();
