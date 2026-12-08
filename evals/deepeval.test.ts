// npm run eval:deepeval: every Scenario against the real model (OPENAI_MODEL), scored by DeepEval. Costs tokens.
import { describe, expect, it } from "vitest";
import "deepeval/vitest";
import { SCENARIOS } from "./scenarios.ts";
import { metricsFor, toTestCase } from "./deepeval.ts";
import { traceScenario } from "./run.ts";

const model = process.env.OPENAI_MODEL;

describe.runIf(model)(`fraud-rule copilot on ${model}`, () => {
  for (const scenario of SCENARIOS) {
    it(scenario.id, async () => {
      const trace = await traceScenario(scenario, model!);
      await expect(toTestCase(scenario, trace)).toPass([...metricsFor(scenario, trace)]);
    });
  }
});
