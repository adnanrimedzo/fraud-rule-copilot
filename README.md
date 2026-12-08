# Fraud-rule copilot

An agent for a payments risk team. It explains why a Transaction was approved, reviewed or blocked. It also designs fraud Rules and back-tests them against 4 weeks of synthetic history, always reporting how many good customers a Rule would hurt.

One agent (OpenAI Agents SDK), four read-only tools, a 12-turn cap, a CLI, an assistant-ui web UI and six eval Scenarios. The innovation is the incremental back-test: every candidate Rule is scored by what it adds to the current Rules (extra fraud caught, recall before and after) against what it costs (good customers newly blocked, or Transactions newly reviewed). Planned and implemented with Claude Code under the working agreement in `CLAUDE.md`; design, prompts, tools and trade-offs are mine.

See `DESIGN.md` for architecture diagrams, domain terms, the planted fraud patterns and trade-offs.

## Run
Requires Node 22 or later.

```bash
npm ci
npm test           # end-to-end tests, no API key needed
npm run typecheck
npm run seed       # optional: writes data/transactions.json for inspection
```

## Web UI
Copy `.env.example` to `.env`, set `OPENAI_API_KEY` (the model IDs are pre-filled, and SDK tracing is off), then:

```bash
npm start          # builds the UI, then serves it on http://localhost:3000
```

The five chips are five of the eval Scenarios; the sixth, "How much fraud do we see in pharmacy purchases?", is typed by hand and must get an honest "there is no pharmacy category". A Stop button ends a running answer. Tool calls appear as collapsible cards; every back-test appears as a ledger card: extra fraud caught, recall before and after, and the good customers it would newly block.

## CLI
To ask the agent from a terminal, copy `.env.example` to `.env`, set `OPENAI_API_KEY` and `OPENAI_MODEL`, then:

```bash
npm run cli -- "Why was tx_00471 approved?"
```

The CLI prints every tool call (`->`) and a short view of its output (`<-`), then the answer and the number of model turns.

## Evals
Six Scenarios, one per UI chip plus the pharmacy question, scored on what the agent did and said (see `DESIGN.md`). Each run costs API tokens.

```bash
npm run eval                            # uses OPENAI_MODEL
npm run eval -- --model gpt-5.6-luna    # the smaller-model comparison
```

Results are recorded per model in `evals/results.json`.

### Results
Recorded on 8 Dec 2026 (`evals/results.json`):

| Scenario | gpt-5.6-sol | gpt-5.6-luna |
|---|---|---|
| explain_block | PASS, 2 turns, 4.4 s | PASS, 2 turns, 4.7 s |
| explain_review | PASS, 2 turns, 2.0 s | PASS, 2 turns, 4.5 s |
| find_gaps | PASS, 5 turns, 8.3 s | PASS, 5 turns, 9.3 s |
| design_rule | PASS, 4 turns, 4.8 s | PASS, 4 turns, 5.7 s |
| decoy_cost | PASS, 3 turns, 2.7 s | PASS, 4 turns, 4.4 s |
| no_such_category | PASS, 2 turns, 1.4 s | PASS, 2 turns, 2.0 s |
| **Total** | **6/6**, 23.5 s | **6/6**, 30.5 s |

Both columns are the latest runs, under the final criteria. Through DeepEval, gpt-5.6-sol also scored 6/6 on both metrics (Scenario criteria and Tool Correctness, 23.5 s).

Luna's first run scored 5/6, and the failure was the eval, not the model: it proposed a review Rule (+60 fraud, 10 good Transactions newly reviewed, none blocked) and reported that cost correctly, but the criterion only accepted a block Rule's "good customers blocked" figure. The criterion was fixed and that answer is now a test. Two such criterion bugs were found by live runs (`DESIGN.md`, trade-off log).

Sol is the demo model: it was faster in these runs (23.5 s against 30.5 s for the six Scenarios). Both models pass everything here, so six Scenarios cannot separate them on quality. OpenAI lists Luna at $0.20 per million input tokens and $1.20 per million output tokens (developers.openai.com/api/docs/models/gpt-5.6-luna, December 2026), so it is the candidate for high-volume use once more Scenarios show where the two differ.

Fresh clone to serving UI (`git clone`, `npm ci`, build, start) took 6 s on a warm npm cache; the clone also passed typecheck, all tests and the DeepEval smoke run.

## One more day
- More Scenarios (other Transactions, a gift-card Rule, follow-up questions) so the Sol/Luna comparison can separate the models on quality, not only on speed.
- An LLM-judge metric in DeepEval (G-Eval on answer quality), marked flaky so it scores without failing the build.
- Follow-up questions in the chat: today each question is answered on its own.
- Close the differencing residual in small-cell suppression (noise or query auditing).
- Trim `find_gaps`: it makes 11 to 13 tool calls; a prompt nudge to stop after the top two segments would make it faster on stage (needs an eval run).

The same Scenarios also run through DeepEval (Vitest under its CLI), scored by our criteria and DeepEval's Tool Correctness metric; neither uses an LLM judge:

```bash
npm run eval:deepeval:smoke   # free: scripted model, proves the wiring
npm run eval:deepeval         # real model (OPENAI_MODEL), costs tokens
```

## License
MIT, see `LICENSE`.
