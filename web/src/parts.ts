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

export const applyEvent = (parts: Part[], event: StreamEvent): Part[] => {
  const last = parts.at(-1);
  switch (event.type) {
    case "text":
      return last?.type === "text"
        ? [...parts.slice(0, -1), { type: "text", text: last.text + event.delta }]
        : [...parts, { type: "text", text: event.delta }];
    case "tool_call": {
      const id = `call-${parts.filter((p) => p.type === "tool-call").length + 1}`;
      const args = JSON.parse(event.arguments) as Record<string, unknown>;
      return [...parts, { type: "tool-call", toolCallId: id, toolName: event.name, args, argsText: event.arguments }];
    }
    case "tool_output": {
      // Results arrive in call order: attach to the first call of that tool still waiting.
      const i = parts.findIndex((p) => p.type === "tool-call" && p.toolName === event.name && !("result" in p));
      if (i === -1) return parts;
      return parts.map((p, j) => (j === i ? { ...p, result: event.output } : p));
    }
    case "done":
      return event.stopped_at_turn_cap ? [...parts, { type: "text", text: event.output }] : parts;
    case "error":
      return [...parts, { type: "text", text: `Error: ${event.message}` }];
  }
};
