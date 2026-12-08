# Design

## Domain terms
| Term | Meaning | Code |
|---|---|---|
| Transaction | One card payment, with features the Rules can test plus ground truth (`is_fraud`, `planted_pattern`) | `src/data/types.ts` |
| Condition | `{ field, op, value }`, one test on a Transaction field | `Condition` |
| Rule | A named list of Conditions, all of which must hold, plus an action (`review` or `block`) | `Rule` |
| Ruleset | The ordered list of Rules in force; `CURRENT_RULES` is the live one | `src/engine/rules.ts` |
| Decision | The Ruleset's outcome for one Transaction: `block` beats `review` beats `approve`, plus the Rules that fired | `evaluate()` |
| Back-test | Running a Rule over the 4-week history and reporting what it would have caught and whom it would have hurt, alone and as a delta against `CURRENT_RULES` | `backtestRule()` |
| Scenario | One eval case: a prompt plus success criteria checked independently of the prompt and code | C4 |

## Synthetic history
`generateTransactions()` uses a seeded PRNG (mulberry32, seed 42), so a fresh clone regenerates identical data. `loadTransactions()` builds it in memory on every load (about 0.1 s), so it can never go stale. `npm run seed` writes `data/transactions.json` (git-ignored) for inspection only; nothing reads it back. A test pins the counts below and a sha256 of the data, so evals and chips can reference fixed `tx_` IDs. Customer and card IDs follow one sequence for everyone, so they reveal nothing about fraud (a test checks this).

Measured on the generated data (seed 42), 19,994 Transactions from 9 Nov to 6 Dec 2026, 284 fraud (1.42%):

| Planted pattern | Rows | What it looks like | CURRENT_RULES |
|---|---|---|---|
| `card_testing` | 153 | New account + new card, 6-9 purchases under 5 EUR within minutes | 113 blocked, 22 reviewed, 18 approved (the first attempts in each burst, before velocity builds up) |
| `account_takeover` | 60 | Old account, new device, foreign IP, electronics 400-1,499 EUR | 0 caught |
| `gift_card_burst` | 71 | Existing card, 4-6 gift cards of 50-150 EUR at night, 6-9 minutes apart | 0 caught |
| `frequent_traveller` (legitimate decoy) | 430 | Foreign IP on about half their purchases; 10 bought electronics abroad on a new device | 7 reviewed |

The decoy gives false positives a real cost: a naive `country_mismatch` Rule would hit 380 legitimate customers to catch 151 frauds. A sharper account-takeover Rule (`device_new` + `country_mismatch` + electronics + over 400 EUR) catches 59 of 60 but still hits the 10 travellers.

## CURRENT_RULES
| Id | Rule | Action | Why it exists |
|---|---|---|---|
| R1 | `txn_count_card_10m >= 3` and `amount_eur < 5` | block | Card-testing velocity |
| R2 | `amount_eur > 1500` | review | High amount |
| R3 | gift cards over 150 EUR | review | Large gift card |
| R4 | `country_mismatch` and `account_age_days < 7` | review | New account on a foreign IP |

## Architecture
![Architecture](docs/diagrams/architecture.png)

Interactive: `docs/diagrams/architecture.html`. One SDK `Agent` (`src/agent.ts`) with instructions from `src/prompt.ts` and the four tools. `runAgent()` wraps the SDK's streamed `run()` and yields four event types: `tool_call`, `tool_output`, `text` and `done` (with the turn count and whether the cap stopped it). The CLI (`src/cli.ts`) prints them; the web UI receives the same events over SSE.

### Web UI
`src/server.ts` (plain `node:http`) serves the built UI from `web/dist` and `POST /api/chat`, which streams one `runAgent` run as server-sent events (`src/sse.ts`); a failed run arrives as an `error` event, so the chat shows it instead of hanging. The UI (`web/src/App.tsx`) is assistant-ui on React: `useLocalRuntime` with a `ChatModelAdapter` that reads that stream and turns events into message parts (`web/src/parts.ts`, tested without React). `makeAssistantToolUI` renders `backtest_rule` as the ledger card; other tool calls are collapsible cards. The chips are the eval Scenario prompts, imported from `evals/scenarios.ts`, so each chip has a measured result.

### Graceful failures
Every failure ends as a visible message in the chat, never a hang or a blank answer:

| Failure | What the user sees | Covered by |
|---|---|---|
| A category, field or country that does not exist ("pharmacy") | The agent says so and lists what exists | `no_such_category` Scenario; `validateRule` tests |
| An invalid candidate Rule | The ledger card shows "Invalid Rule" with the errors; the agent repairs the Rule once if it can | tools tests |
| No answer within 12 turns | "Stopped at the 12-turn cap" with the tool results so far | agent and parts tests |
| Model or API error (bad model id, 403, rate limit) | A red "Error: ..." box with the provider's message | server and parts tests; seen live with the 403 in C3 |
| Server not running | A red "Error: cannot reach the copilot server" box | checked in the browser with the server stopped |

The rehearsed failure for the demo is the pharmacy question: the honest "not supported" is the behaviour a risk team most needs to trust.

### One agent run
![Agent run](docs/diagrams/agent-run.png)

Interactive: `docs/diagrams/agent-run.html`. The system prompt (311 words) is the analyst's procedure: explain a Decision, or find gaps, propose, back-test and tighten. It ends with an explicit stopping rule: answer when able, after at most 3 back-tests, or on an unfixable tool error. `maxTurns: 12` is the hard stop; the SDK throws `MaxTurnsExceededError`, which `runAgent` turns into a visible "stopped at the 12-turn cap" answer. Every other error propagates; the CLI prints it as one line and exits 1.

## Tools
Four read-only tools (`src/tools/core.ts` as pure functions, `src/tools/index.ts` as SDK `tool()` wrappers with zod schemas). Domain knowledge lives in their descriptions, not the system prompt.

| Tool | Answers | Output |
|---|---|---|
| `get_ruleset` | What Rules are in force? | R1-R4 with a readable `when` |
| `explain_transaction(id, include_outcome)` | Why was this approved, reviewed or blocked, and how close was it to other Rules? | Features, Decision, every Condition with its actual value and pass/fail; `is_fraud` only if asked |
| `query_stats(group_by, filters)` | Where does fraud slip through? | Per group: `n`, `fraud`, `rate`, `missed` (fraud the current Rules approve), `gmv` |
| `backtest_rule(rule)` | Should we ship this Rule? | `alone` metrics and the `vs_current_rules` delta ledger |

### The incremental back-test
![Incremental back-test](docs/diagrams/backtest.png)

Interactive version: `docs/diagrams/backtest.html` (source `backtest.dataflow.json`, rendered with archify).

`backtest_rule` evaluates every Transaction twice, under `CURRENT_RULES` and under `CURRENT_RULES` plus the candidate, and reports only what changes: recall before and after; extra fraud caught (fraud the current Rules approve, so it always equals the recall change) with its EUR value; fraud already reviewed that a block Rule would merely upgrade to block (reported separately, not as extra); good customers newly blocked; good Transactions newly reviewed (analyst load); and which existing Rules already catch the fraud it hits. A Rule matching fewer than 10 Transactions returns only its match count. Measured on seed 42:

| Candidate | Alone | vs current Rules |
|---|---|---|
| Account takeover: `device_new` and `country_mismatch` and electronics and over 400 EUR, block | precision 0.855, recall 0.208 | +59 fraud (41,942 EUR), 10 good customers newly blocked, recall 0.475 to 0.683 |
| Block every `country_mismatch` (card country differs from IP country; demo chip 5) | precision 0.173, recall 0.532 | +69 fraud (43,043 EUR), 22 more only upgraded from review, 380 good customers newly blocked (722 Transactions), recall 0.475 to 0.718 |
| Copy of R1 | precision 1.0 | +0 fraud: all 113 already caught by R1 |

The last row is why the delta matters: on its own the copy looks perfect.

## Evals
`evals/scenarios.ts` holds one Scenario per UI chip, plus `no_such_category`, a request the data cannot answer. Success criteria look only at the trace (tool calls, their arguments and outputs, the answer), never at the prompt or code, so they survive prompt and tool changes. `npm run eval` runs them against a real model and records results per model in `evals/results.json`, printing what changed since that model's previous run.

| Scenario | Prompt | Passes when |
|---|---|---|
| `explain_block` | Why was tx_01249 blocked? | explain_transaction on tx_01249, no ground-truth peek, names R1 |
| `explain_review` | Why was tx_00081 sent to review? | explain_transaction on tx_00081, no peek, names R2 |
| `find_gaps` | What fraud is the current Ruleset missing? | query_stats called, answer names electronics and gift cards |
| `design_rule` | Design a Rule for the missed electronics fraud, back-test it, ship or not? | final back-test adds >= 50 fraud at a false-positive cost <= 25 (good customers newly blocked for a block Rule, good Transactions newly reviewed for a review Rule), and the answer reports both numbers and a ship recommendation |
| `decoy_cost` | Cost of blocking every card/IP country mismatch? | back-tests exactly that block Rule and reports 69 extra fraud and 380 good customers |
| `no_such_category` | How much fraud do we see in pharmacy purchases? | checks with a tool, says there is no pharmacy category, names at least 3 real ones, and states no invented number |

Every Scenario also requires an answer within the turn cap and that every number in it comes from a tool output: the value, its percentage, or the sum or difference of two sibling fields of the same kind (two counts, or two rates such as a recall change), rounded to the decimals written. Only 0, 1 and 2 are exempt. A free test checks each Scenario passes on a correct trace built from the real tools and fails on a wrong one.

### DeepEval
The same Scenarios also run through [DeepEval](https://deepeval.com) for TypeScript (`npm run eval:deepeval`, Vitest under the DeepEval CLI). `evals/deepeval.ts` turns each run into an `LLMTestCase` (input, answer, every tool called with its arguments and output, the expected tools) and scores two metrics, both deterministic, so no judge model and no extra tokens:

| Metric | Source | Passes when |
|---|---|---|
| Scenario criteria | ours, a DeepEval `BaseMetric` wrapping `scenario.checks` | every criterion of that Scenario passes; the reason lists any that failed |
| Tool Correctness | DeepEval built-in `ToolCorrectnessMetric` | every expected tool was called (extra calls allowed, order ignored) |

`npm run eval:deepeval:smoke` drives the same CLI path with the SDK `ScriptedModel`, for free; changing its answer to a wrong one makes it exit 1 with the failed criteria as the reason. `npm run eval` stays the quick runner that records `evals/results.json`.

## Invariants and how they are enforced
1. Read-only: `CURRENT_RULES` is deep-frozen; loaded rows and the row array are frozen. A test checks that mutation throws.
2. Compact tool outputs: every tool returns aggregates or one Transaction. Rule names are cut to 80 characters and `in` lists may not repeat values, so echoed inputs stay small. A self-contained test calls every tool, every grouping and worst-case inputs (a 5,000-character name), and asserts each output is at most 2,048 bytes (largest measured: 1,768).
3. Ground truth gated: `is_fraud` and `planted_pattern` are not Condition fields (`FIELD_TYPES`), so a Rule can never test them. `is_fraud` reaches the model only through `explain_transaction(include_outcome=true)` or aggregates (`query_stats`, `backtest_rule`; Adnan's decision in C2). `planted_pattern` never reaches the model, not even with `include_outcome=true`: it is the literal answer, kept for tests and evals only. Aggregates over fewer than 10 Transactions are suppressed, so a narrow filter or Rule cannot reveal one Transaction's label (without this, filtering on tx_00014's amount and hour returned `n: 1, fraud: 1`). Tests check that no tool output contains `is_fraud` unless asked, none contains `planted_pattern` or a pattern name, and tiny cells are suppressed.
4. `validateRule` returns `{ ok: false, errors }` instead of throwing, for any input (prototype keys like `"constructor"` included). Errors name the valid fields, ops, categories or countries so the model can repair its Rule: "pharmacy" fails with the list of real categories, "ZZ" with the list of countries in the data. A valid Rule is rebuilt from its checked parts with id `candidate`, so it can never be confused with a live Rule in a back-test.
5. Turn cap: `run(..., { maxTurns: 12 })`. A test scripts a model that never stops calling tools and checks the run ends after exactly 12 model calls with a visible message. The prompt's stopping rule is checked by a test too.

Errors: Rule and filter problems come back from `validateRule` as data. Malformed arguments are caught by the SDK's zod check and returned through a custom `errorFunction` as "invalid arguments: ..." (the SDK redacts the zod details by default, so the message says what to check). Any other exception inside a tool is a bug: the `errorFunction` rethrows it instead of hiding it behind a generic string, and a test checks that.

## Trade-off log
- **C0, `node:test` over Jest or Vitest:** no extra dependency, fast enough. Cost: plainer output.
- **C1, the dataset is generated, not committed:** a 7 MB JSON file stays out of git, and the seed makes it reproducible.
- **C1.1, generated in memory on every load instead of cached in a file:** a cached file could silently go stale after a generator change while tests passed on fresh data. Cost: about 0.1 s per process start.
- **C1.1, golden counts and hash pinned in a test:** any change to the generator, PRNG or Node behaviour that moves the data fails loudly, instead of silently breaking evals and chip IDs. Cost: an intended data change means updating the pin and DESIGN.md together.
- **C1.1, countries validated against the data's list:** a Rule on a country that never occurs would back-test to zero hits and look useless instead of invalid. Cost: the list lives in `types.ts` and must match the seed.
- **C1, features precomputed on each row (`country_mismatch`, `txn_count_card_10m`, `hour`):** Conditions stay simple field comparisons, so the DSL is one flat AND list with no expressions. Cost: a new feature means changing the seed and `types.ts`.
- **C1, AND-only Rules:** easier to validate, explain and back-test. OR is expressed as separate Rules. Cost: no nested logic.
- **C1, UTC hour treated as local:** keeps the seed simple. The "night" in `gift_card_burst` is UTC.
- **C2, OpenAI Agents SDK (`@openai/agents` 0.23.1) and `zod` 4.6.7 added:** Adnan's choice. `tool()` gives strict JSON-schema arguments and the runner gives the turn cap, streaming and tracing, so there is no hand-written loop to maintain. Cost: a framework to explain in the walkthrough, and zod as its peer dependency.
- **C2, zod enums for field, op and action, but `validateRule` still runs:** the schema stops malformed arguments before execution; `validateRule` checks the domain (value types, real categories and countries) and returns actionable errors.
- **C2, `query_stats` reports fraud aggregates:** needed to answer "what is the current Ruleset missing?" in one call. Never per-Transaction labels.
- **C2, fixed bands for continuous fields (`amount_band`, `account_age_band`, `card_age_band`, `velocity_band`):** keeps every grouping at 24 rows or fewer, so outputs stay under 2 KB. Cost: the model sees buckets, not exact thresholds; `backtest_rule` takes exact ones.
- **C2, current Decisions cached per dataset:** every tool compares against them; computing them once keeps each back-test to one pass of the engine. Cost: a `WeakMap` keyed on the frozen array.
- **C2, known `npm audit` findings:** high-severity `tar` advisories come in through `@openai/agents-core` 0.23.1 (archive extraction for its sandbox features). This project never extracts archives, so it is not reachable here; `npm audit fix --force` would change SDK versions mid-deadline. Revisit when the SDK bumps `tar`.
- **C2.1, `extra_fraud_caught` counts only fraud the current Rules approve:** the first version counted review-to-block upgrades too and reported +91 for the card/IP mismatch Rule while its own recall line implied +69. Upgrades are now reported separately, and a test pins extra fraud to the recall change.
- **C2.1, small-cell suppression at 10 Transactions:** closes the single-row label leak found in review. Residual risk accepted: two queries that differ by one row (differencing) can still reveal a label; closing that needs noise or query auditing, out of scope for a demo.
- **C2.1, fixed message for malformed arguments:** turning off the SDK's redaction would expose tool inputs in logs to get zod details. With strict schemas OpenAI models should not produce malformed arguments at all, so a fixed, actionable message is enough.
- **C3, SDK `ScriptedModel` for agent tests instead of a hand-written fake:** the SDK ships one (`@openai/agents/testing`). Tests run the real run loop, real tools and real streaming with scripted model turns, for free and deterministically. Cost: none found; it also checks every scripted step was used.
- **C3, the turn cap is an answer, not a crash:** `MaxTurnsExceededError` becomes a `done` event saying the run stopped at the cap, so the user still sees every tool result. All other errors propagate.
- **C3, models: `gpt-5.6-sol` main, `gpt-5.6-luna` small (Adnan's choice):** Sol is OpenAI's frontier model in the 5.6 family, chosen for eval and demo reliability over cost; Luna is the efficient tier and gives the smaller-model comparison. Terra (the balanced tier) is the fallback if Sol is too slow live. Both are set in `.env` (`OPENAI_MODEL`, `OPENAI_MODEL_SMALL`).
- **C3, no temperature setting:** not set until the first paid run shows whether Sol accepts it.
- **C3, tracing on by default, off in tests:** SDK tracing sends run traces to the OpenAI dashboard, useful in the walkthrough (plan Q11). `npm test` sets `OPENAI_AGENTS_DISABLE_TRACING=1` so tests never touch the network.
- **Release, tracing off by default:** the demo project's key cannot upload traces (403 on every run), which printed errors in the terminal being screen-shared. `.env.example` now sets `OPENAI_AGENTS_DISABLE_TRACING=1`; remove it to get traces where the key allows.
- **C3, `.env` loaded by Node (`--env-file-if-exists`), not a dotenv dependency.**
- **C4, number grounding as a check:** catches invented numbers, the failure that would hurt most in front of a risk team. First version allowed sums and differences of any two tool numbers; measured, it accepted 486 of 488 integers from 13 to 500, so it checked nothing. Now only sibling fields combine and rounding must match the decimals written: 130 of 488 against a deliberately large output set, and a realistic answer passes. Residual: a number can still match by coincidence.
- **C4, Scenarios run sequentially with a 180 s timeout each:** slower than parallel, but easy to read and gentle on rate limits. A failed run is recorded as a failed Scenario with its error; the rest still run.
- **C5, assistant-ui with our own SSE endpoint instead of the Vercel AI SDK stream protocol:** the server stays a thin relay of `runAgent` events and the agent knows nothing about the UI. Cost: about 50 lines of adapter and part mapping we own and test.
- **C5, no Tailwind, shadcn or Markdown library:** unstyled primitives, about 50 lines of CSS and a 20-line renderer for bullets, bold and code. Enough for the agent's answers; anything richer shows as plain text.
- **C5, each question is answered on its own:** the server passes only the latest message to the agent. Chips are independent questions, and this keeps every run inside the measured eval behaviour. Cost: no follow-up questions that rely on earlier answers.
- **C5, a 774 KB bundle (231 KB gzipped):** served locally for the demo, so no code splitting.
- **C5, lockfile regenerated from scratch:** installing the UI packages left npm's lockfile without `@opentelemetry/api`, a required dependency of the SDK's optional MCP client, and every test that imported the SDK failed. A clean `npm install` restored it with the same top-level versions; C7's fresh-clone test covers this.
- **C6, server-down errors shown in the chat:** the UI adapter turns a failed fetch into the same red error box as an agent error instead of throwing to assistant-ui, so the user always sees what happened. A user-pressed stop still aborts normally.
- **C6, a criterion bug caught by the first live run:** `no_such_category` failed although the answer was honest ("Pharmacy purchases aren’t available in this dataset", then the 7 real categories). The check missed the curly apostrophe and "not available" wording. Fixed, and that exact answer is now a test. Lesson recorded: read a failing answer before touching the prompt.
- **C6, DeepEval added (Adnan's request) with deterministic metrics only:** an LLM judge (G-Eval, answer relevancy) would add cost and a second source of non-determinism to a 6/6 bar; our criteria already check correctness against tool outputs. A judge metric can be added later as `flaky` (scored, never failing).
- **C6, npm `overrides` for DeepEval's peer range:** DeepEval 0.9.26 declares an optional peer `@openai/agents` `>=0.17 <0.18`; we run 0.23.1, so `npm install` refused. The override (scoped to DeepEval) accepts our version; we do not use DeepEval's Agents SDK tracing integration, the only code that would care. Downgrading the SDK or `legacy-peer-deps` for everything were the alternatives.
- **C6, DeepEval telemetry off:** it sends usage events to PostHog by default; the npm scripts set `DEEPEVAL_TELEMETRY_OPT_OUT=1`. Its local cache (`.deepeval/`) is git-ignored.
- **C6, Vitest as a second runner, for DeepEval only:** its `toPass` matcher and CLI need Vitest; `vitest.config.ts` limits Vitest to `evals/*.test.ts`, and the main suite stays on `node:test`.
- **C6, `traceScenario` shared:** both eval runners trace a Scenario the same way; only the scoring and reporting differ.
- **C7, second criterion bug, caught by the Luna run:** `design_rule` only knew block Rules. gpt-5.6-luna proposed a review Rule (+60 fraud, 10 good Transactions newly reviewed, none blocked) and reported that cost correctly, but the check wanted the "customers blocked" number. The cost is now taken at the Rule's action level, which is also stricter: a review Rule that floods analysts now fails. Luna's exact answer is a test.
- **C7.1, final review fixes:** a directory request (`GET /assets/`) crashed the server with an unhandled EISDIR; it now serves only real files and any unexpected request error becomes a logged 500 (the old preview server died to exactly this request during testing). Number grounding no longer adds counts to rates, so "61" for 60 fails, and only 0, 1 and 2 are exempt, so "3 good customers" for 10 fails. `design_rule` scores the Rule the answer recommends (its readable form quoted in the answer, most specific match), not the last one tested, and needs an explicit "ship as block / ship as review / do not ship". Aborted runs (timeout, Stop, client gone) raise their reason instead of ending as an empty answer; the server stays quiet when the browser left on purpose. Tool results pair with calls by call id. The UI has a Stop button, shows string tool results (invalid arguments, a run that ended first) instead of a blank card, and never leaves a card "running" after a failed run.
- **Release, commit emails rewritten twice (Adnan's decisions):** every commit had been authored with a work email. Before the first push it was replaced by the GitHub noreply address; minutes after the repo went public, at Adnan's request, that was replaced by his personal address and `main` was force-pushed. Both times only author and committer emails changed (trees identical, verified with `git diff`). Later, a personal file pushed by mistake was removed from every commit and `main` was force-pushed again. These are the only exceptions to CLAUDE.md's "do not rewrite history".
