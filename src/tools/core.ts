// The four read-only tools as pure functions over the history. Outputs are compact aggregates (<= ~2 KB).
// Ground truth: is_fraud appears only in explain_transaction(include_outcome=true) and in aggregates;
// planted_pattern never appears.
import type { Condition, Decision, Transaction } from "../data/types.ts";
import { CURRENT_RULES, describe, evaluate, holds, matches, validateRule, whenText } from "../engine/rules.ts";

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const eur = (x: number) => Math.round(x);
const SEVERITY: Record<Decision["outcome"], number> = { approve: 0, review: 1, block: 2 };
// Below this many Transactions, fraud counts would reveal individual labels (invariant 3).
const MIN_CELL = 10;
const SUPPRESSED = `fewer than ${MIN_CELL} Transactions`;

// Current Decisions, computed once per dataset: every tool compares against them.
const decisionCache = new WeakMap<readonly Transaction[], Map<string, Decision>>();
const currentDecisions = (txs: readonly Transaction[]): Map<string, Decision> => {
  let cached = decisionCache.get(txs);
  if (!cached) {
    cached = new Map(txs.map((t) => [t.id, evaluate(t, CURRENT_RULES)]));
    decisionCache.set(txs, cached);
  }
  return cached;
};

export const getRuleset = () => ({
  rules: CURRENT_RULES.map((r) => ({ id: r.id, name: r.name, action: r.action, when: whenText(r) })),
});

export const explainTransaction = (txs: readonly Transaction[], args: { id: string; include_outcome: boolean }) => {
  const tx = txs.find((t) => t.id === args.id);
  if (!tx) {
    return { error: `no transaction ${args.id}; ids run from ${txs[0]?.id} to ${txs.at(-1)?.id}` };
  }
  const decision = currentDecisions(txs).get(tx.id)!;
  return {
    id: tx.id,
    ts: tx.ts,
    features: {
      customer_id: tx.customer_id,
      card_id: tx.card_id,
      amount_eur: tx.amount_eur,
      category: tx.category,
      merchant_country: tx.merchant_country,
      card_country: tx.card_country,
      ip_country: tx.ip_country,
      country_mismatch: tx.country_mismatch,
      device_new: tx.device_new,
      card_age_days: tx.card_age_days,
      account_age_days: tx.account_age_days,
      hour: tx.hour,
      txn_count_card_10m: tx.txn_count_card_10m,
    },
    decision: decision.outcome,
    rules: CURRENT_RULES.map((r) => ({
      id: r.id,
      action: r.action,
      fired: decision.fired.some((f) => f.rule_id === r.id),
      conditions: r.conditions.map((c) => ({ test: describe(c), actual: tx[c.field], pass: holds(tx, c) })),
    })),
    ...(args.include_outcome ? { outcome: { is_fraud: tx.is_fraud } } : {}),
  };
};

const band = (x: number, edges: number[], unit = ""): string => {
  const i = edges.findIndex((e) => x < e);
  if (i === -1) return `${edges.at(-1)}${unit}+`;
  return `${i === 0 ? 0 : edges[i - 1]}-${edges[i]}${unit}`;
};
const AMOUNT_EDGES = [5, 50, 150, 400, 1500];
const AGE_EDGES = [1, 7, 30, 180];

export const GROUP_BYS = [
  "category",
  "merchant_country",
  "card_country",
  "ip_country",
  "country_mismatch",
  "device_new",
  "hour",
  "amount_band",
  "account_age_band",
  "card_age_band",
  "velocity_band",
  "decision",
] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

// Derived groupings keep continuous fields to a handful of buckets, so the output stays small.
const GROUPERS: Record<Exclude<GroupBy, "decision">, (t: Transaction) => string> = {
  category: (t: Transaction) => t.category,
  merchant_country: (t: Transaction) => t.merchant_country,
  card_country: (t: Transaction) => t.card_country,
  ip_country: (t: Transaction) => t.ip_country,
  country_mismatch: (t: Transaction) => String(t.country_mismatch),
  device_new: (t: Transaction) => String(t.device_new),
  hour: (t: Transaction) => String(t.hour),
  amount_band: (t: Transaction) => band(t.amount_eur, AMOUNT_EDGES),
  account_age_band: (t: Transaction) => band(t.account_age_days, AGE_EDGES, "d"),
  card_age_band: (t: Transaction) => band(t.card_age_days, AGE_EDGES, "d"),
  velocity_band: (t: Transaction) => (t.txn_count_card_10m >= 3 ? "3+" : String(t.txn_count_card_10m)),
};
const AGE_BANDS = ["0-1d", "1-7d", "7-30d", "30-180d", "180d+"];
const ORDERED: Record<string, string[]> = {
  amount_band: ["0-5", "5-50", "50-150", "150-400", "400-1500", "1500+"],
  account_age_band: AGE_BANDS,
  card_age_band: AGE_BANDS,
  velocity_band: ["1", "2", "3+"],
  decision: ["approve", "review", "block"],
  hour: Array.from({ length: 24 }, (_, h) => String(h)),
};

export const queryStats = (txs: readonly Transaction[], args: { group_by: GroupBy; filters: Condition[] }) => {
  if (args.filters.length > 0) {
    const check = validateRule({ action: "review", conditions: args.filters });
    if (!check.ok) return { error: "invalid filters", errors: check.errors.map((e) => `filters: ${e}`) };
  }
  const decisions = currentDecisions(txs);
  const keyOf =
    args.group_by === "decision" ? (t: Transaction) => decisions.get(t.id)!.outcome : GROUPERS[args.group_by];
  const rows = txs.filter((t) => args.filters.every((c) => holds(t, c)));
  const stat = (list: readonly Transaction[]) => {
    const gmv = eur(list.reduce((a, t) => a + t.amount_eur, 0));
    if (list.length < MIN_CELL) {
      return { n: list.length, fraud: null, rate: null, missed: null, gmv, suppressed: SUPPRESSED };
    }
    const fraud = list.filter((t) => t.is_fraud);
    return {
      n: list.length,
      fraud: fraud.length,
      rate: r4(fraud.length / list.length),
      missed: fraud.filter((t) => decisions.get(t.id)!.outcome === "approve").length,
      gmv,
    };
  };
  const groups = [...Map.groupBy(rows, keyOf)].map(([key, list]) => ({ key, ...stat(list) }));
  const order = ORDERED[args.group_by];
  groups.sort(order ? (a, b) => order.indexOf(a.key) - order.indexOf(b.key) : (a, b) => b.n - a.n);
  return { group_by: args.group_by, filters: args.filters.map(describe), total: stat(rows), groups };
};

export const backtestRule = (txs: readonly Transaction[], args: { rule: unknown }) => {
  const check = validateRule(args.rule);
  if (!check.ok) return { error: "invalid rule", errors: check.errors };
  const rule = check.rule;
  const decisions = currentDecisions(txs);
  const fraudTotal = txs.filter((t) => t.is_fraud).length;

  const alone = { fires: 0, fraud_caught: 0, good_hit: 0, good_gmv_eur: 0 };
  const aloneGoodCustomers = new Set<string>();
  let caughtBefore = 0;
  let caughtAfter = 0;
  const delta = {
    extra_fraud_caught: 0,
    extra_fraud_eur: 0,
    fraud_upgraded_review_to_block: 0,
    good_txns_newly_blocked: 0,
    good_gmv_newly_blocked_eur: 0,
    good_txns_newly_reviewed: 0,
  };
  const newlyBlockedCustomers = new Set<string>();
  const alreadyCaughtBy: Record<string, number> = {};
  const outcomeChanges: Record<string, number> = {};

  for (const t of txs) {
    const before = decisions.get(t.id)!;
    const fires = matches(t, rule);
    const after = fires ? evaluate(t, [...CURRENT_RULES, rule]) : before;
    if (t.is_fraud && before.outcome !== "approve") caughtBefore++;
    if (t.is_fraud && after.outcome !== "approve") caughtAfter++;
    if (fires) {
      alone.fires++;
      if (t.is_fraud) {
        alone.fraud_caught++;
        for (const f of before.fired) alreadyCaughtBy[f.rule_id] = (alreadyCaughtBy[f.rule_id] ?? 0) + 1;
      } else {
        alone.good_hit++;
        alone.good_gmv_eur += t.amount_eur;
        aloneGoodCustomers.add(t.customer_id);
      }
    }
    if (SEVERITY[after.outcome] <= SEVERITY[before.outcome]) continue;
    const change = `${before.outcome}->${after.outcome}`;
    outcomeChanges[change] = (outcomeChanges[change] ?? 0) + 1;
    if (t.is_fraud && before.outcome === "approve") {
      delta.extra_fraud_caught++;
      delta.extra_fraud_eur += t.amount_eur;
    } else if (t.is_fraud) {
      delta.fraud_upgraded_review_to_block++;
    } else if (after.outcome === "block") {
      delta.good_txns_newly_blocked++;
      delta.good_gmv_newly_blocked_eur += t.amount_eur;
      newlyBlockedCustomers.add(t.customer_id);
    } else {
      delta.good_txns_newly_reviewed++;
    }
  }

  const summary = { name: rule.name, action: rule.action, when: whenText(rule) };
  if (alone.fires < MIN_CELL) {
    return { rule: summary, fires: alone.fires, suppressed: `${SUPPRESSED} match; broaden the Rule to see its metrics` };
  }
  return {
    rule: summary,
    alone: {
      ...alone,
      good_gmv_eur: eur(alone.good_gmv_eur),
      good_customers_hit: aloneGoodCustomers.size,
      precision: r3(alone.fraud_caught / alone.fires),
      recall: r3(alone.fraud_caught / fraudTotal),
    },
    vs_current_rules: {
      recall_before: r3(caughtBefore / fraudTotal),
      recall_after: r3(caughtAfter / fraudTotal),
      ...delta,
      extra_fraud_eur: eur(delta.extra_fraud_eur),
      good_gmv_newly_blocked_eur: eur(delta.good_gmv_newly_blocked_eur),
      good_customers_newly_blocked: newlyBlockedCustomers.size,
      already_caught_by: alreadyCaughtBy,
      outcome_changes: outcomeChanges,
    },
  };
};
