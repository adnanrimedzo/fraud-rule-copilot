// assistant-ui chat on top of our own SSE endpoint: useLocalRuntime + a ChatModelAdapter that reads the
// agent's stream. Tool calls render as collapsible cards; backtest_rule renders as a ledger card.
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  makeAssistantToolUI,
  useLocalRuntime,
  type ChatModelAdapter,
  type ThreadAssistantMessagePart,
} from "@assistant-ui/react";
import { Fragment, type ReactNode } from "react";
import { SCENARIOS } from "../../evals/scenarios.ts";
import { parseSSE } from "../../src/sse.ts";
import { applyEvent, type Part } from "./parts.ts";

// Each chip is exactly an eval Scenario prompt, so every chip has a measured pass/fail.
const CHIPS = SCENARIOS.flatMap((s) => (s.chip ? [{ label: s.chip, prompt: s.prompt }] : []));

const adapter: ChatModelAdapter = {
  async *run({ messages, abortSignal }) {
    // Each question is answered on its own: the agent sees only the latest message.
    const prompt = (messages.at(-1)?.content ?? [])
      .map((p) => (p.type === "text" ? p.text : ""))
      .join("\n");
    let parts: Part[] = [];
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt }),
        signal: abortSignal,
      });
      if (!res.ok || !res.body) throw new Error(`server error ${res.status}: ${await res.text()}`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const { events, rest } = parseSSE(buffer + value);
        buffer = rest;
        parts = events.reduce(applyEvent, parts);
        yield { content: parts as unknown as ThreadAssistantMessagePart[] };
      }
    } catch (error) {
      if (abortSignal.aborted) throw error; // the user pressed stop
      // Server down or network failure: show it in the chat, like an agent error.
      const message = error instanceof Error ? error.message : String(error);
      parts = applyEvent(parts, { type: "error", message: `cannot reach the copilot server (${message})` });
      yield { content: parts as unknown as ThreadAssistantMessagePart[] };
    }
  },
};

// Just enough Markdown for the agent's answers: bullets, **bold** and `code`.
const inline = (line: string): ReactNode[] =>
  line.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((chunk, i) =>
    chunk.startsWith("**") ? <strong key={i}>{chunk.slice(2, -2)}</strong>
    : chunk.startsWith("`") ? <code key={i}>{chunk.slice(1, -1)}</code>
    : <Fragment key={i}>{chunk}</Fragment>,
  );
const Markdown = ({ text }: { text: string }) => {
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) blocks.push(<ul key={blocks.length}>{bullets.map((b, i) => <li key={i}>{inline(b)}</li>)}</ul>);
    bullets = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*[-*] /.test(line)) bullets.push(line.replace(/^\s*[-*] /, ""));
    else {
      flush();
      if (line.trim()) blocks.push(<p key={blocks.length}>{inline(line)}</p>);
    }
  }
  flush();
  return <div className="answer">{blocks}</div>;
};

const ToolCard = ({ toolName, argsText, result }: { toolName: string; argsText: string; result?: unknown }) => (
  <details className="tool">
    <summary>
      {result === undefined ? "running " : ""}
      <b>{toolName}</b> <code>{argsText}</code>
    </summary>
    <pre>{JSON.stringify(result, null, 2)}</pre>
  </details>
);

type Ledger = {
  error?: string;
  errors?: string[];
  suppressed?: string;
  rule?: { name: string; action: string; when: string };
  alone?: { precision: number; fires: number };
  vs_current_rules?: {
    recall_before: number;
    recall_after: number;
    extra_fraud_caught: number;
    extra_fraud_eur: number;
    fraud_upgraded_review_to_block: number;
    good_customers_newly_blocked: number;
    good_txns_newly_blocked: number;
    good_txns_newly_reviewed: number;
    already_caught_by: Record<string, number>;
  };
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

// The innovation, made visible: what adding this Rule to the current Rules would change.
const BacktestLedger = makeAssistantToolUI<{ rule?: { name?: string } }, Ledger | string>({
  toolName: "backtest_rule",
  render: ({ args, argsText, result }) => {
    if (!result) return <div className="ledger pending">Back-testing {args.rule?.name ?? "Rule"}...</div>;
    // A string result is the SDK's "invalid arguments" message or "no result: the run ended first".
    if (typeof result === "string") return <div className="ledger bad">{args.rule?.name ?? "Rule"}: {result}</div>;
    if (result.error) return <div className="ledger bad">Invalid Rule: {result.errors?.join("; ")}</div>;
    const d = result.vs_current_rules;
    return (
      <div className="ledger">
        <div className="ledger-head">
          <span className={`action ${result.rule?.action}`}>{result.rule?.action}</span> <b>{result.rule?.name}</b>
          <div><code>{result.rule?.when}</code></div>
        </div>
        {result.suppressed || !d ? (
          <div className="muted">Metrics hidden: {result.suppressed}</div>
        ) : (
          <table>
            <tbody>
              <tr className="good"><td>Extra fraud caught</td><td>+{d.extra_fraud_caught} (EUR {d.extra_fraud_eur.toLocaleString("en")})</td></tr>
              <tr><td>Recall</td><td>{pct(d.recall_before)} to {pct(d.recall_after)}</td></tr>
              <tr className={d.good_customers_newly_blocked > 0 ? "bad" : ""}><td>Good customers newly blocked</td><td>{d.good_customers_newly_blocked} ({d.good_txns_newly_blocked} Transactions)</td></tr>
              <tr><td>Good Transactions newly reviewed</td><td>{d.good_txns_newly_reviewed}</td></tr>
              <tr className="muted"><td>Fraud only upgraded review to block</td><td>{d.fraud_upgraded_review_to_block}</td></tr>
              <tr className="muted"><td>Already caught by</td><td>{Object.entries(d.already_caught_by).map(([k, v]) => `${k}: ${v}`).join(", ") || "none"}</td></tr>
              <tr className="muted"><td>Precision on its own</td><td>{result.alone ? pct(result.alone.precision) : ""}</td></tr>
            </tbody>
          </table>
        )}
        <details className="raw"><summary>arguments</summary><code>{argsText}</code></details>
      </div>
    );
  },
});

const UserMessage = () => (
  <MessagePrimitive.Root className="msg user">
    <MessagePrimitive.Parts />
  </MessagePrimitive.Root>
);
const AssistantMessage = () => (
  <MessagePrimitive.Root className="msg assistant">
    <MessagePrimitive.Parts>
      {({ part }) => {
        if (part.type === "text" && part.text.startsWith("Error: ")) return <div className="error">{part.text}</div>;
        if (part.type === "text") return <Markdown text={part.text} />;
        if (part.type === "tool-call") return part.toolUI ?? <ToolCard {...part} />;
        return null;
      }}
    </MessagePrimitive.Parts>
  </MessagePrimitive.Root>
);

export const App = () => {
  const runtime = useLocalRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <BacktestLedger />
      <header>
        <h1>Fraud-rule copilot</h1>
        <p>Explains Decisions and back-tests fraud Rules on 4 weeks of synthetic card Transactions. Read-only.</p>
      </header>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport className="viewport">
          <ThreadPrimitive.Messages>
            {({ message }) => (message.role === "user" ? <UserMessage /> : <AssistantMessage />)}
          </ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>
        <div className="chips">
          {CHIPS.map((c) => (
            <ThreadPrimitive.Suggestion key={c.prompt} prompt={c.prompt} send className="chip">
              {c.label}
            </ThreadPrimitive.Suggestion>
          ))}
        </div>
        <ComposerPrimitive.Root className="composer">
          <ComposerPrimitive.Input placeholder="Ask about a Transaction or a Rule..." className="input" rows={1} />
          <ComposerPrimitive.Send className="send">Ask</ComposerPrimitive.Send>
          <ComposerPrimitive.Cancel className="cancel">Stop</ComposerPrimitive.Cancel>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
};
