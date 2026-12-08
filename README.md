# Fraud-rule copilot

An agent for a payments risk team. It explains why a Transaction was approved, reviewed or blocked. It also designs fraud Rules and back-tests them against 4 weeks of synthetic history, always reporting how many good customers a Rule would hurt.

Work in progress: data, rule engine and tests are in; tools, agent, evals and UI follow. See `DESIGN.md` for domain terms, the planted fraud patterns and trade-offs.

## Run
Requires Node 22 or later.

```bash
npm install
npm test           # end-to-end tests, no API key needed
npm run typecheck
npm run seed       # optional: data/transactions.json is also generated on first load
```
