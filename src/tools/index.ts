// SDK wrappers: zod schemas for argument shape, descriptions for domain knowledge.
// validateRule still checks every Rule and filter, so errors come back as data.
import { ModelBehaviorError, tool } from "@openai/agents";
import { z } from "zod";
import { CATEGORIES, FIELD_TYPES, type Condition, type Transaction } from "../data/types.ts";
import { GROUP_BYS, backtestRule, explainTransaction, getRuleset, queryStats } from "./core.ts";

const condition = z.object({
  field: z.enum(Object.keys(FIELD_TYPES) as [string, ...string[]]),
  op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "in"]),
  value: z.union([z.number(), z.string(), z.boolean(), z.array(z.string())]),
});

const FIELDS_DOC = `Fields: amount_eur, txn_count_card_10m (purchases on the card in the last 10 minutes, this one included), card_age_days, account_age_days, hour (0-23) take numbers with eq/neq/gt/gte/lt/lte; device_new and country_mismatch (card country differs from IP country) take true/false with eq/neq; category (${CATEGORIES.join(", ")}) and merchant_country, card_country, ip_country (2-letter codes) take strings with eq/neq/in (in takes an array).`;

// Bad arguments from the model become an actionable message; anything else is a bug and must surface.
// The SDK redacts the zod details by default, so the message names what to check instead.
const errorFunction = (_context: unknown, error: unknown): string => {
  if (!(error instanceof ModelBehaviorError)) throw error;
  return "invalid arguments: they do not match this tool's JSON schema. Use only the listed enum values for group_by, field, op and action, and send every required field.";
};

export const makeTools = (txs: readonly Transaction[]) => [
  tool({
    name: "get_ruleset",
    description:
      "List the fraud Rules currently in force (CURRENT_RULES). A Rule fires when all its Conditions hold; a Transaction is blocked if any blocking Rule fires, else reviewed if any review Rule fires, else approved. Call this before proposing a new Rule so you do not duplicate one.",
    parameters: z.object({}),
    execute: () => getRuleset(),
    errorFunction,
  }),
  tool({
    name: "explain_transaction",
    description:
      "Explain one Transaction's Decision: its features, and for every current Rule whether each Condition passed, with the actual value. Use it to answer why a Transaction was approved, reviewed or blocked, and how close it came to other Rules. Set include_outcome to true only when the user asks whether it was really fraud; it adds the ground-truth label.",
    parameters: z.object({
      id: z.string().describe('Transaction id such as "tx_00042"'),
      include_outcome: z.boolean().describe("Add is_fraud (ground truth). Default to false."),
    }),
    execute: (args) => explainTransaction(txs, args),
    errorFunction,
  }),
  tool({
    name: "query_stats",
    description: `Aggregate the 4-week history (about 20k Transactions) by one dimension, optionally filtered. Each group reports n (Transactions), fraud (confirmed fraud), rate (fraud / n), missed (fraud that the current Rules approve) and gmv (EUR). Use it to find where fraud slips through, then design a Rule for that segment. Bands are half-open, lower bound included: amount_band "5-50" means 5 <= amount_eur < 50 (EUR); account_age_band and card_age_band in days; velocity_band from txn_count_card_10m; decision is the current Decision. Groups with fewer than 10 Transactions show fraud, rate and missed as null (suppressed), so no single Transaction's outcome is revealed. Filters are Conditions, all of which must hold. ${FIELDS_DOC} Unknown values come back as an error listing the valid ones: there is no such data outside these fields and categories.`,
    parameters: z.object({
      group_by: z.enum(GROUP_BYS),
      filters: z.array(condition).describe("Conditions to filter by; [] for the whole history"),
    }),
    execute: (args) => queryStats(txs, { group_by: args.group_by, filters: args.filters as Condition[] }),
    errorFunction,
  }),
  tool({
    name: "backtest_rule",
    description: `Back-test a candidate Rule on the 4-week history. "alone" is the Rule on its own: fires, fraud_caught, good_hit (legitimate Transactions it hits), precision, recall, good_customers_hit. "vs_current_rules" is what adding it to the current Rules would change, which is what matters: recall_before and recall_after, extra_fraud_caught (fraud the current Rules approve that this Rule would catch; it equals the recall change) and its EUR value, fraud_upgraded_review_to_block (fraud already reviewed that a block Rule would now block, not extra), good_customers_newly_blocked and good_txns_newly_blocked (false-positive cost of a block Rule), good_txns_newly_reviewed (analyst load of a review Rule), already_caught_by (fraud the Rule hits that existing Rules already catch, by Rule id; one Transaction counts under every Rule that fired on it). A Rule matching fewer than 10 Transactions returns only fires, with its metrics suppressed. Always report the false-positive cost. A high-precision Rule with extra_fraud_caught 0 only duplicates existing Rules. ${FIELDS_DOC} Invalid Rules come back as errors listing what to fix.`,
    parameters: z.object({
      rule: z.object({
        name: z.string(),
        action: z.enum(["review", "block"]),
        conditions: z.array(condition).describe("All must hold for the Rule to fire; 1 to 6 Conditions"),
      }),
    }),
    execute: (args) => backtestRule(txs, args),
    errorFunction,
  }),
];
