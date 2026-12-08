# Fraud-rule copilot

An agent for a payments risk team. It explains why a Transaction was approved, reviewed or blocked. It also designs fraud Rules and back-tests them against 4 weeks of synthetic history, always reporting how many good customers a Rule would hurt.

Work in progress: data, rule engine, the four tools, the agent, its CLI, the eval harness and the web UI are in. See `DESIGN.md` for domain terms, the planted fraud patterns and trade-offs.

## Run
Requires Node 22 or later.

```bash
npm install
npm test           # end-to-end tests, no API key needed
npm run typecheck
npm run seed       # optional: writes data/transactions.json for inspection
```

## Web UI
Copy `.env.example` to `.env`, set `OPENAI_API_KEY` (the model IDs are pre-filled), then:

```bash
npm start          # builds the UI, then serves it on http://localhost:3000
```

The five chips are five of the eval Scenarios; the sixth, "How much fraud do we see in pharmacy purchases?", is typed by hand and must get an honest "there is no pharmacy category". Tool calls appear as collapsible cards; every back-test appears as a ledger card: extra fraud caught, recall before and after, and the good customers it would newly block.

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

The same Scenarios also run through DeepEval (Vitest under its CLI), scored by our criteria and DeepEval's Tool Correctness metric; neither uses an LLM judge:

```bash
npm run eval:deepeval:smoke   # free: scripted model, proves the wiring
npm run eval:deepeval         # real model (OPENAI_MODEL), costs tokens
```
