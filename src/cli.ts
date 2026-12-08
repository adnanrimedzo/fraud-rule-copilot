// npm run cli -- "<prompt>": runs the agent once and prints its work, then its answer.
import type { Model } from "@openai/agents";
import { runAgent } from "./agent.ts";

const brief = (x: unknown, max = 160) => {
  const s = typeof x === "string" ? x : JSON.stringify(x);
  return s.length > max ? `${s.slice(0, max)}...` : s;
};

export const main = async (
  args: string[],
  deps: { model?: string | Model; write?: (s: string) => void } = {},
): Promise<number> => {
  const write = deps.write ?? ((s: string) => process.stdout.write(s));
  const prompt = args.join(" ").trim();
  if (!prompt) {
    write('usage: npm run cli -- "<prompt>"\n');
    return 2;
  }
  const model = deps.model ?? process.env.OPENAI_MODEL;
  if (!model) {
    write("OPENAI_MODEL is not set. Copy .env.example to .env and set OPENAI_API_KEY and OPENAI_MODEL.\n");
    return 1;
  }
  try {
    for await (const event of runAgent(prompt, { model })) {
      if (event.type === "tool_call") write(`-> ${event.name} ${event.arguments}\n`);
      else if (event.type === "tool_output") write(`<- ${event.name} ${brief(event.output)}\n\n`);
      else if (event.type === "text") write(event.delta);
      else write(`${event.stopped_at_turn_cap ? event.output : ""}\n[${event.turns} turns]\n`);
    }
  } catch (error) {
    // Surfaced, not hidden: one readable line and a failing exit code (API errors, network, bad model id).
    write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  return 0;
};

if (import.meta.filename === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2));
}
