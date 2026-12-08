// The same Scenarios, scored through DeepEval: each agent run becomes an LLMTestCase (answer plus the
// tools it called), checked by two deterministic metrics, so no judge model and no extra cost:
//   ScenarioCriteriaMetric  our trace-based criteria (evals/scenarios.ts), as a DeepEval metric
//   ToolCorrectnessMetric   DeepEval's built-in check that the expected tools were called
import { BaseMetric, ToolCorrectnessMetric } from "deepeval/metrics";
import { LLMTestCase, ToolCall } from "deepeval/test-case";
import type { Scenario, Trace } from "./scenarios.ts";

export const toTestCase = (scenario: Scenario, trace: Trace): LLMTestCase =>
  new LLMTestCase({
    input: scenario.prompt,
    actualOutput: trace.answer,
    toolsCalled: trace.calls.map((c) => new ToolCall({ name: c.name, inputParameters: c.args, output: c.output })),
    expectedTools: scenario.expectedTools.map((name) => new ToolCall({ name })),
    additionalMetadata: { scenario: scenario.id, turns: trace.turns, stopped_at_turn_cap: trace.stopped_at_turn_cap },
  });

// A class only because DeepEval metrics are BaseMetric subclasses (CLAUDE.md: no classes unless needed).
export class ScenarioCriteriaMetric extends BaseMetric {
  override requiredParams = [];
  constructor(
    private readonly scenario: Scenario,
    private readonly trace: Trace,
  ) {
    super(1, { showIndicator: false });
  }

  // Score is the share of criteria passed; the threshold of 1 means every criterion must pass.
  // The test case carries the same run; the criteria read the richer Trace (tool outputs included).
  async measure(_testCase?: LLMTestCase): Promise<number> {
    const checks = this.scenario.checks(this.trace);
    const failed = checks.filter((c) => !c.pass);
    this.score = (checks.length - failed.length) / checks.length;
    this.success = failed.length === 0;
    this.reason = this.success
      ? `all ${checks.length} criteria passed`
      : `failed: ${failed.map((c) => (c.detail ? `${c.name} (${c.detail})` : c.name)).join("; ")}`;
    return this.score;
  }

  override get name(): string {
    return "Scenario criteria";
  }
}

export const metricsFor = (scenario: Scenario, trace: Trace) =>
  [new ScenarioCriteriaMetric(scenario, trace), new ToolCorrectnessMetric({ threshold: 1, showIndicator: false })] as const;
