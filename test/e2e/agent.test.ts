import { test } from "node:test";
import assert from "node:assert/strict";
import { setTracingDisabled } from "@openai/agents";
import { ScriptedModel, assistantMessage, functionCall, modelError } from "@openai/agents/testing";
import { MAX_TURNS, makeAgent, runAgent, type AgentEvent } from "../../src/agent.ts";
import { INSTRUCTIONS } from "../../src/prompt.ts";
import { main } from "../../src/cli.ts";

// The real SDK run loop and real tools; only the model is scripted. No network, no cost.
setTracingDisabled(true);

const collect = async (gen: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> => {
  const events: AgentEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
};

test("the agent has the four tools and the prompt is under 400 words with a stopping rule", () => {
  const agent = makeAgent(new ScriptedModel([]));
  assert.deepEqual(agent.tools.map((t) => t.name).sort(), ["backtest_rule", "explain_transaction", "get_ruleset", "query_stats"]);
  const words = INSTRUCTIONS.split(/\s+/).filter(Boolean).length;
  assert.ok(words < 400, `prompt has ${words} words`);
  assert.match(INSTRUCTIONS, /Stop when/);
});

test("a tool loop runs real tools and streams tool calls, outputs and the answer", async () => {
  const model = new ScriptedModel([
    [functionCall("explain_transaction", { id: "tx_00471", include_outcome: false }, { callId: "c1" })],
    [assistantMessage("tx_00471 was approved: no Rule fired.")],
  ]);
  const events = await collect(runAgent("Why was tx_00471 approved?", { model }));

  const call = events.find((e) => e.type === "tool_call");
  assert.deepEqual(call, { type: "tool_call", id: "c1", name: "explain_transaction", arguments: '{"id":"tx_00471","include_outcome":false}' });
  assert.equal(events.find((e) => e.type === "tool_output")?.type === "tool_output" && (events.find((e) => e.type === "tool_output") as { id: string }).id, "c1");
  const output = events.find((e) => e.type === "tool_output");
  assert.equal(output?.type === "tool_output" && (output.output as { decision: string }).decision, "approve");
  assert.ok(events.some((e) => e.type === "text" && e.delta.includes("approved")));
  assert.deepEqual(events.at(-1), {
    type: "done",
    output: "tx_00471 was approved: no Rule fired.",
    turns: 2,
    stopped_at_turn_cap: false,
  });
  // The tool really ran: its output went back to the model on the second call.
  assert.match(JSON.stringify(model.calls[1]), /"decision\\":\\"approve\\"/);
  model.assertComplete();
});

test("the 12-turn cap stops a run that never answers, and says so", async () => {
  const model = new ScriptedModel(
    Array.from({ length: MAX_TURNS + 1 }, (_, i) => [functionCall("get_ruleset", {}, { callId: `c${i}` })]),
  );
  const events = await collect(runAgent("loop forever", { model }));
  assert.equal(model.calls.length, MAX_TURNS);
  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") {
    assert.equal(done.stopped_at_turn_cap, true);
    assert.match(done.output, /12-turn cap/);
  }
});

test("CLI prints each tool call and the answer", async () => {
  const model = new ScriptedModel([
    [functionCall("get_ruleset", {}, { callId: "c1" })],
    [assistantMessage("Four Rules are live.")],
  ]);
  let out = "";
  const code = await main(["What Rules are live?"], { model, write: (s) => (out += s) });
  assert.equal(code, 0);
  assert.match(out, /-> get_ruleset \{\}/);
  assert.match(out, /Four Rules are live\./);
});

test("CLI refuses to start without a prompt or a model, with a clear message", async () => {
  let out = "";
  const write = (s: string) => (out += s);
  assert.equal(await main([], { write }), 2);
  assert.match(out, /usage: npm run cli -- "<prompt>"/);

  const saved = process.env.OPENAI_MODEL;
  delete process.env.OPENAI_MODEL;
  try {
    out = "";
    assert.equal(await main(["hi"], { write }), 1);
    assert.match(out, /OPENAI_MODEL is not set/);
  } finally {
    if (saved !== undefined) process.env.OPENAI_MODEL = saved;
  }
});

test("CLI reports a model failure as one clear line and exit code 1, not a stack trace", async () => {
  const model = new ScriptedModel([modelError(new Error("403 Project does not have access to model `x`"))]);
  let out = "";
  const code = await main(["hi"], { model, write: (s) => (out += s) });
  assert.equal(code, 1);
  assert.equal(out, "error: 403 Project does not have access to model `x`\n");
});

test("an aborted run (timeout or client gone) raises its reason instead of ending as an empty answer", async () => {
  const model = new ScriptedModel([[assistantMessage("never seen")]]);
  const controller = new AbortController();
  controller.abort(new Error("scenario timed out"));
  await assert.rejects(collect(runAgent("hi", { model, signal: controller.signal })), /scenario timed out/);
});
