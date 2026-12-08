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

## Invariants and how they are enforced
1. Read-only: `CURRENT_RULES` is deep-frozen; loaded rows and the row array are frozen. A test checks that mutation throws.
2. Compact tool outputs: C2.
3. Ground truth gated: `is_fraud` and `planted_pattern` are not Condition fields (`FIELD_TYPES`), so a Rule can never test them. `is_fraud` reaches the model only through `explain_transaction(include_outcome=true)` or back-test aggregates. `planted_pattern` never reaches the model, not even with `include_outcome=true`: it is the literal answer, kept for tests and evals only. C2 enforces both in tool outputs.
4. `validateRule` returns `{ ok: false, errors }` instead of throwing, for any input (prototype keys like `"constructor"` included). Errors name the valid fields, ops, categories or countries so the model can repair its Rule: "pharmacy" fails with the list of real categories, "ZZ" with the list of countries in the data. A valid Rule is rebuilt from its checked parts with id `candidate`, so it can never be confused with a live Rule in a back-test.
5. Turn cap: C3.

## Trade-off log
- **C0, `node:test` over Jest or Vitest:** no extra dependency, fast enough. Cost: plainer output.
- **C1, the dataset is generated, not committed:** a 7 MB JSON file stays out of git, and the seed makes it reproducible.
- **C1.1, generated in memory on every load instead of cached in a file:** a cached file could silently go stale after a generator change while tests passed on fresh data. Cost: about 0.1 s per process start.
- **C1.1, golden counts and hash pinned in a test:** any change to the generator, PRNG or Node behaviour that moves the data fails loudly, instead of silently breaking evals and chip IDs. Cost: an intended data change means updating the pin and DESIGN.md together.
- **C1.1, countries validated against the data's list:** a Rule on a country that never occurs would back-test to zero hits and look useless instead of invalid. Cost: the list lives in `types.ts` and must match the seed.
- **C1, features precomputed on each row (`country_mismatch`, `txn_count_card_10m`, `hour`):** Conditions stay simple field comparisons, so the DSL is one flat AND list with no expressions. Cost: a new feature means changing the seed and `types.ts`.
- **C1, AND-only Rules:** easier to validate, explain and back-test. OR is expressed as separate Rules. Cost: no nested logic.
- **C1, UTC hour treated as local:** keeps the seed simple. The "night" in `gift_card_burst` is UTC.
