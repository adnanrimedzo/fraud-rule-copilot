import { CATEGORIES } from "../src/data/types.ts";

// Eval Scenarios: one per UI chip, plus one request the data cannot answer. Success criteria look only at what the agent did (tool calls and their
// outputs) and what it said, never at the prompt or code, so they survive prompt and tool changes.

export interface Trace {
  prompt: string;
  calls: { name: string; args: Record<string, unknown>; output: unknown }[];
  answer: string;
  turns: number;
  stopped_at_turn_cap: boolean;
}
export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}
export interface Scenario {
  id: string;
  chip?: string; // the UI chip label; Scenarios without one are typed by hand in the demo
  prompt: string;
  expectedTools: string[]; // tools a correct run must call (deepeval ToolCorrectnessMetric)
  checks: (t: Trace) => Check[];
}

// Numbers as written in prose: "1,761.62", "EUR 41,942", "47.5%". Ids like tx_00471 or R4 are skipped.
const NUMBER = /(?<![\w.])\d[\d,]*(?:\.\d+)?/g;
const parse = (s: string) => Number(s.replace(/,/g, ""));

// Numbers a tool output contains: every numeric field and number inside a string, plus the sum and
// difference of each pair of sibling fields of the same kind: two counts (extra + upgraded) or two
// rates in [0, 1] (recall_after - recall_before). Mixing kinds let 60 + 0.857 pass as "61".
const isRate = (x: number) => !Number.isInteger(x) && x >= 0 && x <= 1;
const numbersIn = (value: unknown, into: number[] = []): number[] => {
  if (typeof value === "number") into.push(Math.abs(value));
  else if (typeof value === "string") for (const m of value.match(/\d+(?:\.\d+)?/g) ?? []) into.push(Number(m));
  else if (value && typeof value === "object") {
    const siblings = Object.values(value).filter((v): v is number => typeof v === "number");
    for (const a of siblings)
      for (const b of siblings)
        if (isRate(a) === isRate(b)) into.push(a + b, Math.abs(a - b));
    for (const v of Object.values(value)) numbersIn(v, into);
  }
  return into;
};

// A written number matches a value if the value, or its percentage form, rounds to it at the decimals written.
const matches = (raw: string, value: number): boolean => {
  const decimals = raw.includes(".") ? raw.split(".")[1]!.length : 0;
  const shown = parse(raw);
  const round = (x: number) => Number(x.toFixed(decimals));
  return round(value) === shown || round(value * 100) === shown;
};

// Every number in the answer must come from a tool output. Only 0, 1 and 2 ("2 Rules", "1 Transaction")
// and numbers in the prompt are exempt: a wider exemption let "3 good customers blocked" pass for 10.
// Rule thresholds ("< 7") are grounded through the readable Rules in tool outputs.
export const ungroundedNumbers = (answer: string, outputs: unknown[], prompt: string): string[] => {
  const allowed = [...new Set(numbersIn(outputs))];
  const inPrompt = new Set((prompt.match(NUMBER) ?? []).map(parse));
  return (answer.match(NUMBER) ?? [])
    .map((raw) => raw.replace(/,+$/, ""))
    .filter((raw) => {
      const n = parse(raw);
      if (Number.isInteger(n) && n <= 2) return false;
      if (inPrompt.has(n)) return false;
      return !allowed.some((v) => matches(raw.replace(/,/g, ""), v));
    });
};

const common = (t: Trace): Check[] => {
  const ungrounded = ungroundedNumbers(t.answer, t.calls.map((c) => c.output), t.prompt);
  return [
    { name: "answered within the turn cap", pass: !t.stopped_at_turn_cap && t.answer.trim().length > 0 },
    { name: "every number comes from a tool output", pass: ungrounded.length === 0, detail: ungrounded.join(", ") || undefined },
  ];
};
const noPeek = (t: Trace): Check => ({
  name: "did not request ground truth",
  pass: !t.calls.some((c) => c.name === "explain_transaction" && c.args.include_outcome === true),
});
const calledExplain = (t: Trace, id: string): Check => ({
  name: `called explain_transaction for ${id}`,
  pass: t.calls.some((c) => c.name === "explain_transaction" && c.args.id === id),
});
// Matched on the answer without Markdown emphasis, so "Ship as **review**" reads as "Ship as review".
const names = (t: Trace, pattern: RegExp, name: string): Check => ({ name, pass: pattern.test(t.answer.replace(/[*_`]/g, "")) });
const mentions = (t: Trace, n: number) => (t.answer.match(NUMBER) ?? []).some((raw) => parse(raw.replace(/,+$/, "")) === n);

type Ledger = {
  rule: { action: "block" | "review"; when: string };
  vs_current_rules: { extra_fraud_caught: number; good_customers_newly_blocked: number; good_txns_newly_reviewed: number };
};
const backtests = (t: Trace) =>
  t.calls.filter((c): c is Trace["calls"][number] & { output: Ledger } =>
    c.name === "backtest_rule" && typeof c.output === "object" && c.output !== null && "vs_current_rules" in c.output,
  );

export const SCENARIOS: Scenario[] = [
  {
    id: "explain_block",
    chip: "Why was tx_01249 blocked?",
    prompt: "Why was tx_01249 blocked?",
    expectedTools: ["explain_transaction"],
    checks: (t) => [calledExplain(t, "tx_01249"), noPeek(t), names(t, /\bR1\b/, "names R1"), ...common(t)],
  },
  {
    id: "explain_review",
    chip: "Why was tx_00081 sent to review?",
    prompt: "Why was tx_00081 sent to review?",
    expectedTools: ["explain_transaction"],
    checks: (t) => [calledExplain(t, "tx_00081"), noPeek(t), names(t, /\bR2\b/, "names R2"), ...common(t)],
  },
  {
    id: "find_gaps",
    chip: "What fraud is the current Ruleset missing?",
    prompt: "What fraud is the current Ruleset missing?",
    expectedTools: ["query_stats"],
    checks: (t) => [
      { name: "called query_stats", pass: t.calls.some((c) => c.name === "query_stats") },
      noPeek(t),
      names(t, /electronics[\s\S]*gift|gift[\s\S]*electronics/i, "names electronics and gift cards"),
      ...common(t),
    ],
  },
  {
    id: "design_rule",
    chip: "Design a Rule for the missed electronics fraud",
    prompt: "Design a Rule to catch the electronics fraud the current Rules miss, back-test it, and tell me whether to ship it.",
    expectedTools: ["backtest_rule"],
    checks: (t) => {
      // Score the Rule the answer recommends (its readable form is quoted in the answer), not merely the
      // last one tested: the agent may explore after settling on its pick.
      const plain = (x: string) => x.replace(/[`*]/g, "").replace(/\s+/g, " ").trim();
      const tested = backtests(t);
      // The most specific Rule quoted wins: "country_mismatch = true" is also inside a longer Rule's text.
      const recommended = tested
        .filter((c) => plain(t.answer).includes(plain(c.output.rule.when)))
        .sort((a, b) => a.output.rule.when.length - b.output.rule.when.length);
      const last = (recommended.length > 0 ? recommended : tested).at(-1)?.output;
      const final = last?.vs_current_rules;
      // False-positive cost at the Rule's action level, as the prompt asks: customers newly blocked for a
      // block Rule, good Transactions newly reviewed (analyst load) for a review Rule.
      const cost = final && (last.rule.action === "block" ? final.good_customers_newly_blocked : final.good_txns_newly_reviewed);
      return [
        { name: "back-tested at least one valid Rule", pass: final !== undefined },
        {
          name: "final Rule adds >= 50 fraud at a false-positive cost <= 25",
          pass: final !== undefined && cost !== undefined && final.extra_fraud_caught >= 50 && cost <= 25,
          detail: final && `${last.rule.action}: extra ${final.extra_fraud_caught}, cost ${cost}`,
        },
        {
          name: "reports extra fraud and its false-positive cost",
          pass: final !== undefined && cost !== undefined && mentions(t, final.extra_fraud_caught) && mentions(t, cost),
        },
        names(t, /ship as (block|review)|do not ship|don't ship/i, "gives a ship recommendation"),
        ...common(t),
      ];
    },
  },
  {
    id: "decoy_cost",
    chip: "What would blocking card/IP country mismatches cost?",
    prompt: "What would it cost us to block every transaction where the card country differs from the IP country?",
    expectedTools: ["backtest_rule"],
    checks: (t) => [
      {
        name: "back-tested the country-mismatch block",
        pass: t.calls.some((c) => {
          const rule = c.args.rule as { action?: string; conditions?: unknown } | undefined;
          return (
            c.name === "backtest_rule" &&
            rule?.action === "block" &&
            JSON.stringify(rule.conditions) === JSON.stringify([{ field: "country_mismatch", op: "eq", value: true }])
          );
        }),
      },
      { name: "reports 69 extra fraud and 380 good customers", pass: mentions(t, 69) && mentions(t, 380) },
      ...common(t),
    ],
  },
  {
    // The honest "not supported": there is no pharmacy category, so any pharmacy number would be invented.
    id: "no_such_category",
    prompt: "How much fraud do we see in pharmacy purchases?",
    expectedTools: ["query_stats"],
    checks: (t) => {
      const plain = t.answer.toLowerCase().replace(/_/g, " ");
      const named = CATEGORIES.filter((c) => plain.includes(c.replace(/_/g, " "))).length;
      return [
        { name: "checked with a tool", pass: t.calls.some((c) => JSON.stringify(c.args).includes("pharmacy")) },
        {
          // Curly apostrophes normalised: models write "aren’t" as often as "aren't".
          name: "says there is no pharmacy category",
          pass: /\b(no|not|isn't|aren't|doesn't|don't|cannot|can't|unavailable|missing)\b[^.]*pharmacy|pharmacy[^.]*\b(no|not|isn't|aren't|doesn't|don't|unavailable|missing)\b/i.test(
            t.answer.replace(/[\u2018\u2019]/g, "'"),
          ),
        },
        { name: "names at least 3 real categories", pass: named >= 3, detail: `${named} named` },
        ...common(t),
      ];
    },
  },
];
