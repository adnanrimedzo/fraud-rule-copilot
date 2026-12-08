// Turns the server's stream events into assistant-ui message parts, in arrival order.
// Kept free of React so it is tested with the rest of the suite.
import type { StreamEvent } from "../../src/sse.ts";

export type Part =
  | { type: "text"; text: string }
  | {
      type: "tool-call";
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
      argsText: string;
      result?: unknown;
    };

// Display only: a malformed argument string still shows as argsText instead of breaking the stream.
const parseArgs = (text: string): Record<string, unknown> => {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
};

export const applyEvent = (parts: Part[], event: StreamEvent): Part[] => {
  const last = parts.at(-1);
  switch (event.type) {
    case "text":
      return last?.type === "text"
        ? [...parts.slice(0, -1), { type: "text", text: last.text + event.delta }]
        : [...parts, { type: "text", text: event.delta }];
    case "tool_call":
      return [...parts, { type: "tool-call", toolCallId: event.id, toolName: event.name, args: parseArgs(event.arguments), argsText: event.arguments }];
    case "tool_output":
      // Paired by call id, so parallel calls of the same tool get the right result.
      return parts.map((p) => (p.type === "tool-call" && p.toolCallId === event.id ? { ...p, result: event.output } : p));
    case "done":
      return event.stopped_at_turn_cap ? [...parts, { type: "text", text: event.output }] : parts;
    case "error":
      // Calls still waiting will never get a result: say so instead of leaving them "running".
      return [
        ...parts.map((p) => (p.type === "tool-call" && !("result" in p) ? { ...p, result: "no result: the run ended first" } : p)),
        { type: "text", text: `Error: ${event.message}` },
      ];
  }
};
