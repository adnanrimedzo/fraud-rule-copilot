// One agent, four read-only tools, run by the OpenAI Agents SDK with a hard turn cap.
// runAgent streams events so the CLI and the web UI can show the agent's work as it happens.
import { Agent, MaxTurnsExceededError, run, type Model } from "@openai/agents";
import { loadTransactions } from "./data/seed.ts";
import type { Transaction } from "./data/types.ts";
import { INSTRUCTIONS } from "./prompt.ts";
import { makeTools } from "./tools/index.ts";

export const MAX_TURNS = 12;

export type AgentEvent =
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "tool_output"; id: string; name: string; output: unknown }
  | { type: "text"; delta: string }
  | { type: "done"; output: string; turns: number; stopped_at_turn_cap: boolean };

let history: readonly Transaction[] | undefined;
const getHistory = () => (history ??= loadTransactions());

// model: an OpenAI model id such as process.env.OPENAI_MODEL, or a Model instance (tests use ScriptedModel).
export const makeAgent = (model: string | Model) =>
  new Agent({ name: "Fraud-rule copilot", instructions: INSTRUCTIONS, model, tools: makeTools(getHistory()) });

export async function* runAgent(
  prompt: string,
  options: { model: string | Model; signal?: AbortSignal },
): AsyncGenerator<AgentEvent> {
  const result = await run(makeAgent(options.model), prompt, {
    stream: true,
    maxTurns: MAX_TURNS,
    signal: options.signal,
  });
  try {
    for await (const event of result) {
      if (event.type === "raw_model_stream_event" && event.data.type === "output_text_delta") {
        yield { type: "text", delta: event.data.delta };
      } else if (event.type === "run_item_stream_event" && event.item.type === "tool_call_item") {
        const raw = event.item.rawItem;
        if (raw.type === "function_call") yield { type: "tool_call", id: raw.callId, name: raw.name, arguments: raw.arguments };
      } else if (event.type === "run_item_stream_event" && event.item.type === "tool_call_output_item") {
        const raw = event.item.rawItem;
        if (raw.type === "function_call_result") yield { type: "tool_output", id: raw.callId, name: raw.name, output: event.item.output };
      }
    }
    // The SDK ends the stream quietly on abort; surface it so a timeout is never an empty "answer".
    if (options.signal?.aborted) throw options.signal.reason ?? new Error("run aborted");
    await result.completed;
  } catch (error) {
    // The cap is an expected outcome, shown to the user; anything else is a real failure and propagates.
    if (!(error instanceof MaxTurnsExceededError)) throw error;
    yield {
      type: "done",
      output: `Stopped at the ${MAX_TURNS}-turn cap before reaching an answer. The tool results above are what was found so far.`,
      turns: MAX_TURNS,
      stopped_at_turn_cap: true,
    };
    return;
  }
  yield { type: "done", output: String(result.finalOutput ?? ""), turns: result.currentTurn, stopped_at_turn_cap: false };
}
