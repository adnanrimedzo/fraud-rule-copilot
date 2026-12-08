// npm run eval:deepeval:smoke: the DeepEval CLI path end to end with a scripted model. Free, no network.
import { describe, expect, it } from "vitest";
import "deepeval/vitest";
import { setTracingDisabled } from "@openai/agents";
import { ScriptedModel, assistantMessage, functionCall } from "@openai/agents/testing";
import { SCENARIOS } from "./scenarios.ts";
import { metricsFor, toTestCase } from "./deepeval.ts";
import { traceScenario } from "./run.ts";

setTracingDisabled(true);
const scenario = SCENARIOS.find((s) => s.id === "explain_block")!;

describe("DeepEval wiring (scripted model)", () => {
  it("explain_block passes both metrics", async () => {
    const model = new ScriptedModel([
      [functionCall("explain_transaction", { id: "tx_01249", include_outcome: false }, { callId: "c1" })],
      [assistantMessage("tx_01249 was blocked by R1: txn_count_card_10m 5 and amount_eur 2.87.")],
    ]);
    const trace = await traceScenario(scenario, model);
    await expect(toTestCase(scenario, trace)).toPass([...metricsFor(scenario, trace)]);
  });
});
