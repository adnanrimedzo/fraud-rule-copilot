# Fraud-rule copilot — rules for AI coding agents

Context: Grafana Labs agentic-LLM take-home. Repo due **Wed 9 Dec 13:00 CET**; interview Thu 10 Dec 14:00 CET (10-min demo, 40-min code walkthrough). Graded on clear thinking, trade-offs and a reliable demo, not production readiness. Adnan must be able to explain every line.

## Mission
One agent, four read-only tools, that (1) explains why a transaction was approved / reviewed / blocked and (2) designs and back-tests fraud rules against 4 weeks of synthetic history, always reporting the false-positive cost. Read `README.md` and `DESIGN.md` for architecture and domain terms; use those terms verbatim (Transaction, Rule, Condition, Ruleset, Decision, Back-test, Scenario).

## Skills and references to apply
- Anthropic *Building effective agents* and *Writing tools for agents*: simplest system that works; invest in tool descriptions, compact outputs, actionable errors.
- OpenAI *A practical guide to building agents*: model + tools + instructions; instructions from the human procedure; guardrails; evaluate before adding complexity.
- Grafana engineering practice: scenarios with success criteria decoupled from prompt/code; the agent shows its work.
- Local: TypeScript strict, `npm run typecheck`, `npm run cli -- "<prompt>"`, `npm run eval`, conventional commits.

## Working loop (each cycle)
1. Plan the slice in ≤ 3 bullets: what, files touched, how it is verified. Wait for "go".
2. Add the check first (scenario, smoke command or assertion), then the smallest change that passes.
3. Verify: typecheck; run the affected prompt via CLI; run `npm run eval` after any prompt or tool-description change and compare with the previous `evals/results.json`.
4. One conventional commit per cycle with a *why* in the body; note trade-offs in `DESIGN.md`.
5. Report in ≤ 5 lines: what changed, evidence, next step, open decisions.

## Definition of done
Slice: typecheck passes; behaviour covered by a scenario or smoke command; invariants below hold; fresh-clone instructions still work; commit explains why.
Project: fresh clone to working UI in < 3 min with only `OPENAI_API_KEY`; all five UI chips give correct, tool-backed answers; "pharmacy" prompt gets an honest "no such category"; `npm run eval` 5/5 on the chosen model plus a smaller-model comparison in the README; demo rehearsed at ≤ 8 min with one graceful failure.

## Invariants
1. Tools are read-only; nothing mutates `CURRENT_RULES` or the dataset.
2. Tool outputs are aggregates (≤ ~2 KB); no raw row dumps except a single `explain_transaction`.
3. `is_fraud` reaches the model only via `explain_transaction(include_outcome=true)` or aggregates (`query_stats`, `backtest_rule`); `planted_pattern` never reaches the model.
4. Every LLM-supplied rule passes `validateRule`; errors are returned as data, never thrown.
5. Hard cap of 12 model turns; the prompt has an explicit stopping rule.

## What NOT to do
- **Do not guess. If you are unsure about intent, scope, a domain term, a threshold, or whether something is in scope, stop and ask Adnan one precise question with your recommended default.** A wrong assumption costs more than a question.
- Do not start a cycle, run `npm run eval` on a paid model, or change the system prompt without an explicit "go".
- The agent runs on the OpenAI Agents SDK (Adnan's decision, recorded in `DESIGN.md`). Do not add other dependencies, frameworks (LangChain, others), or new tools without asking and recording the reason in `DESIGN.md`.
- Do not change `src/data/types.ts`, the rule DSL, or the seed data's planted patterns without asking; evals depend on them.
- Do not write to production rules, add auth, persistence, deployment, multi-agent orchestration, or UI polish. Say "out of scope" and move on.
- Do not fabricate results. Never claim a test or eval passed without pasting the command and its output. Never invent numbers for the README.
- Do not squash or rewrite git history; it is evidence of iteration. Do not commit `.env` or `data/transactions.json`.
- Do not catch and hide errors; errors are values returned to the model, exceptions are bugs to surface.
- Do not put domain knowledge in the system prompt (keep it < 400 words) when it belongs in a tool description.
- Do not refactor, rename, or "clean up" code outside the current slice.
- Do not use `any` (the SDK owns the OpenAI response adapter); no classes unless state demands it; no emojis in code or docs.
- Do not chain cycles unattended or make a change that makes the demo riskier before the deadline; put it under "one more day" in the README instead.

## Tie-breakers
Fewer tools over more. A worse UI over a flaky demo. An honest "not supported" over a guess. Deleting over adding. Asking over assuming.
