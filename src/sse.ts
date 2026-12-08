// Server-sent events between the server and the web UI: agent events, plus one error event on failure.
import type { AgentEvent } from "./agent.ts";

export type StreamEvent = AgentEvent | { type: "error"; message: string };

export const encodeEvent = (event: StreamEvent): string => `data: ${JSON.stringify(event)}\n\n`;

// Incremental: returns complete events and the unfinished tail to prepend to the next chunk.
export const parseSSE = (buffer: string): { events: StreamEvent[]; rest: string } => {
  const blocks = buffer.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events = blocks
    .map((block) => block.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line): line is string => line !== undefined)
    .map((line) => JSON.parse(line.slice("data: ".length)) as StreamEvent);
  return { events, rest };
};
