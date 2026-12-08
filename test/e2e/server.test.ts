import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { setTracingDisabled } from "@openai/agents";
import { ScriptedModel, assistantMessage, functionCall, modelError } from "@openai/agents/testing";
import { createAppServer } from "../../src/server.ts";
import { encodeEvent, parseSSE, type StreamEvent } from "../../src/sse.ts";
import { applyEvent, type Part } from "../../web/src/parts.ts";

// The real HTTP server, SSE stream and agent loop; only the model is scripted.
setTracingDisabled(true);

const withServer = async (model: ScriptedModel, staticDir: string, fn: (base: string) => Promise<void>) => {
  const server = createAppServer({ model, staticDir });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};
const staticDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "frc-web-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>copilot</title>");
  mkdirSync(join(dir, "assets"));
  return dir;
};
const chat = async (base: string, body: unknown) => {
  const res = await fetch(`${base}/api/chat`, { method: "POST", body: JSON.stringify(body) });
  return { res, events: parseSSE(await res.text()).events };
};

test("parseSSE reassembles events split across chunks", () => {
  const wire = encodeEvent({ type: "text", delta: "hello" }) + encodeEvent({ type: "tool_call", id: "c1", name: "get_ruleset", arguments: "{}" });
  const first = parseSSE(wire.slice(0, 20));
  assert.deepEqual(first.events, []);
  const second = parseSSE(first.rest + wire.slice(20));
  assert.deepEqual(second.events, [
    { type: "text", delta: "hello" },
    { type: "tool_call", id: "c1", name: "get_ruleset", arguments: "{}" },
  ]);
  assert.equal(second.rest, "");
});

test("POST /api/chat streams the agent's tool calls, outputs, text and done over SSE", async () => {
  const model = new ScriptedModel([
    [functionCall("get_ruleset", {}, { callId: "c1" })],
    [assistantMessage("Four Rules are live.")],
  ]);
  const dir = staticDir();
  try {
    await withServer(model, dir, async (base) => {
      const { res, events } = await chat(base, { prompt: "What Rules are live?" });
      assert.equal(res.headers.get("content-type"), "text/event-stream");
      assert.deepEqual(events.map((e) => e.type), ["tool_call", "tool_output", "text", "done"]);
      const out = events[1] as Extract<StreamEvent, { type: "tool_output" }>;
      assert.equal((out.output as { rules: unknown[] }).rules.length, 4);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model failure reaches the UI as an error event, not a dropped connection", async () => {
  const model = new ScriptedModel([modelError(new Error("403 no access to model"))]);
  const dir = staticDir();
  try {
    await withServer(model, dir, async (base) => {
      const { events } = await chat(base, { prompt: "hi" });
      assert.deepEqual(events.at(-1), { type: "error", message: "403 no access to model" });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bad requests and static files", async () => {
  const dir = staticDir();
  try {
    await withServer(new ScriptedModel([]), dir, async (base) => {
      const bad = await fetch(`${base}/api/chat`, { method: "POST", body: "{}" });
      assert.equal(bad.status, 400);
      assert.match(await bad.text(), /prompt/);
      const page = await fetch(`${base}/`);
      assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
      assert.match(await page.text(), /copilot/);
      assert.equal((await fetch(`${base}/../package.json`)).status, 404);
      // A directory path must not crash the server (it used to throw EISDIR and exit).
      assert.equal((await fetch(`${base}/assets/`)).status, 404);
      assert.equal((await fetch(`${base}/`)).status, 200, "server still up");
    });
    await withServer(new ScriptedModel([]), join(dir, "missing"), async (base) => {
      const page = await fetch(`${base}/`);
      assert.equal(page.status, 503);
      assert.match(await page.text(), /npm run build/);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the UI turns stream events into ordered message parts with tool results attached", () => {
  const events: StreamEvent[] = [
    { type: "text", delta: "Checking" },
    { type: "tool_call", id: "c7", name: "backtest_rule", arguments: '{"rule":{"name":"x"}}' },
    { type: "tool_output", id: "c7", name: "backtest_rule", output: { vs_current_rules: { extra_fraud_caught: 59 } } },
    { type: "text", delta: "Ship " },
    { type: "text", delta: "it." },
    { type: "done", output: "Ship it.", turns: 3, stopped_at_turn_cap: false },
  ];
  const parts = events.reduce<Part[]>(applyEvent, []);
  assert.deepEqual(parts, [
    { type: "text", text: "Checking" },
    {
      type: "tool-call",
      toolCallId: "c7",
      toolName: "backtest_rule",
      args: { rule: { name: "x" } },
      argsText: '{"rule":{"name":"x"}}',
      result: { vs_current_rules: { extra_fraud_caught: 59 } },
    },
    { type: "text", text: "Ship it." },
  ]);
  const capped = applyEvent([], { type: "done", output: "Stopped at the 12-turn cap.", turns: 12, stopped_at_turn_cap: true });
  assert.deepEqual(capped, [{ type: "text", text: "Stopped at the 12-turn cap." }]);
  const failed = applyEvent([], { type: "error", message: "403" });
  assert.deepEqual(failed, [{ type: "text", text: "Error: 403" }]);
});

test("parts: same-name calls pair by id, bad arguments do not break the stream, failed runs close open calls", () => {
  const events: StreamEvent[] = [
    { type: "tool_call", id: "a", name: "query_stats", arguments: '{"group_by":"hour"}' },
    { type: "tool_call", id: "b", name: "query_stats", arguments: "{not json" },
    { type: "tool_output", id: "b", name: "query_stats", output: "second" },
    { type: "error", message: "timeout" },
  ];
  const parts = events.reduce<Part[]>(applyEvent, []);
  assert.deepEqual(parts, [
    { type: "tool-call", toolCallId: "a", toolName: "query_stats", args: { group_by: "hour" }, argsText: '{"group_by":"hour"}', result: "no result: the run ended first" },
    { type: "tool-call", toolCallId: "b", toolName: "query_stats", args: {}, argsText: "{not json", result: "second" },
    { type: "text", text: "Error: timeout" },
  ]);
});
