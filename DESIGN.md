# Design

## Domain terms
| Term | Meaning | Code |
|---|---|---|
| Transaction | One card payment, with features the Rules can test plus ground truth (`is_fraud`, `planted_pattern`) | `src/data/types.ts` |
| Condition | `{ field, op, value }`, one test on a Transaction field | `Condition` |
| Rule | A named list of Conditions, all of which must hold, plus an action (`review` or `block`) | `Rule` |
| Ruleset | The ordered list of Rules in force; `CURRENT_RULES` is the live one | `src/engine/rules.ts` |
| Decision | The Ruleset's outcome for one Transaction: `block` beats `review` beats `approve`, plus the Rules that fired | `evaluate()` |
| Back-test | Running a Rule over the 4-week history and reporting what it would have caught and whom it would have hurt | C2 |
| Scenario | One eval case: a prompt plus success criteria checked independently of the prompt and code | C4 |

## Synthetic history
`generateTransactions()` uses a seeded PRNG (mulberry32, seed 42), so a fresh clone regenerates identical data. `data/transactions.json` is git-ignored and written on first load (`loadTransactions`) or by `npm run seed`.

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

## Invariants and how they are enforced
1. Read-only: `CURRENT_RULES` is deep-frozen; loaded rows and the row array are frozen. A test checks that mutation throws.
2. Compact tool outputs: C2.
3. Ground truth gated: `is_fraud` and `planted_pattern` are not Condition fields (`FIELD_TYPES`), so a Rule can never test them; tool gating comes in C2.
4. `validateRule` returns `{ ok: false, errors }` instead of throwing. Errors name the valid fields, ops or categories so the model can repair its Rule. "pharmacy" fails with the list of real categories.
5. Turn cap: C3.

## Trade-off log
- **C0, `node:test` over Jest or Vitest:** no extra dependency, fast enough. Cost: plainer output.
- **C1, the dataset is generated, not committed:** a 7 MB JSON file stays out of git, and the seed makes it reproducible. Cost: the first run takes about 0.1 s to generate it.
- **C1, features precomputed on each row (`country_mismatch`, `txn_count_card_10m`, `hour`):** Conditions stay simple field comparisons, so the DSL is one flat AND list with no expressions. Cost: a new feature means changing the seed and `types.ts`.
- **C1, AND-only Rules:** easier to validate, explain and back-test. OR is expressed as separate Rules. Cost: no nested logic.
- **C1, UTC hour treated as local:** keeps the seed simple. The "night" in `gift_card_burst` is UTC.
