# Fraud-rule copilot

An agent for a payments risk team. It explains why a Transaction was approved, reviewed or blocked. It also designs fraud Rules and back-tests them against 4 weeks of synthetic history, always reporting how many good customers a Rule would hurt.

Work in progress: data, rule engine, the four tools, the agent, its CLI and the eval harness are in; the UI follows. See `DESIGN.md` for domain terms, the planted fraud patterns and trade-offs.

## Run
Requires Node 22 or later.

```bash
npm install
npm test           # end-to-end tests, no API key needed
npm run typecheck
npm run seed       # optional: writes data/transactions.json for inspection
```

To ask the agent, copy `.env.example` to `.env`, set `OPENAI_API_KEY` and `OPENAI_MODEL`, then:

```bash
npm run cli -- "Why was tx_00471 approved?"
```

The CLI prints every tool call (`->`) and a short view of its output (`<-`), then the answer and the number of model turns.

## Evals
Five Scenarios, one per UI chip, scored on what the agent did and said (see `DESIGN.md`). Each run costs API tokens.

```bash
npm run eval                            # uses OPENAI_MODEL
npm run eval -- --model gpt-5.6-luna    # the smaller-model comparison
```

Results are recorded per model in `evals/results.json`.
