import {
  CATEGORIES,
  COUNTRIES,
  FIELD_TYPES,
  type Action,
  type Condition,
  type Decision,
  type Field,
  type Op,
  type Rule,
  type Ruleset,
  type Transaction,
} from "../data/types.ts";

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

// The live Ruleset. Frozen: tools read it, nothing may change it.
export const CURRENT_RULES: Ruleset = deepFreeze([
  {
    id: "R1",
    name: "Card-testing velocity",
    action: "block",
    conditions: [
      { field: "txn_count_card_10m", op: "gte", value: 3 },
      { field: "amount_eur", op: "lt", value: 5 },
    ],
  },
  {
    id: "R2",
    name: "High amount",
    action: "review",
    conditions: [{ field: "amount_eur", op: "gt", value: 1500 }],
  },
  {
    id: "R3",
    name: "Large gift card",
    action: "review",
    conditions: [
      { field: "category", op: "eq", value: "gift_cards" },
      { field: "amount_eur", op: "gt", value: 150 },
    ],
  },
  {
    id: "R4",
    name: "New account, foreign IP",
    action: "review",
    conditions: [
      { field: "country_mismatch", op: "eq", value: true },
      { field: "account_age_days", op: "lt", value: 7 },
    ],
  },
]);

export const holds = (tx: Transaction, c: Condition): boolean => {
  const actual = tx[c.field];
  switch (c.op) {
    case "eq":
      return actual === c.value;
    case "neq":
      return actual !== c.value;
    case "gt":
      return (actual as number) > (c.value as number);
    case "gte":
      return (actual as number) >= (c.value as number);
    case "lt":
      return (actual as number) < (c.value as number);
    case "lte":
      return (actual as number) <= (c.value as number);
    case "in":
      return (c.value as string[]).includes(actual as string);
  }
};

const SYMBOL: Record<Op, string> = { eq: "=", neq: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=", in: "in" };

// "amount_eur < 5", "ip_country in [ES, TR]": the form the model and the analyst read.
export const describe = (c: Condition): string =>
  `${c.field} ${SYMBOL[c.op]} ${Array.isArray(c.value) ? `[${c.value.join(", ")}]` : String(c.value)}`;
export const whenText = (rule: Rule): string => rule.conditions.map(describe).join(" AND ");

export const matches = (tx: Transaction, rule: Rule): boolean => rule.conditions.every((c) => holds(tx, c));

// Block beats review beats approve.
export const evaluate = (tx: Transaction, ruleset: Ruleset): Decision => {
  const fired = ruleset.filter((r) => matches(tx, r)).map((r) => ({ rule_id: r.id, action: r.action }));
  const outcome = fired.some((f) => f.action === "block") ? "block" : fired.length > 0 ? "review" : "approve";
  return { outcome, fired };
};

const OPS_BY_TYPE: Record<(typeof FIELD_TYPES)[Field], readonly Op[]> = {
  number: ["eq", "neq", "gt", "gte", "lt", "lte"],
  boolean: ["eq", "neq"],
  category: ["eq", "neq", "in"],
  country: ["eq", "neq", "in"],
};
const ACTIONS: readonly Action[] = ["review", "block"];
const MAX_CONDITIONS = 6;
const MAX_NAME = 80; // the name is echoed back, so it must not inflate tool outputs
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

const checkValue = (field: Field, op: Op, value: unknown): string | null => {
  const type = FIELD_TYPES[field];
  if (op === "in") {
    if (!Array.isArray(value) || value.length === 0) return `${field}: op "in" needs a non-empty array`;
    if (new Set(value).size !== value.length) return `${field}: op "in" has duplicate values`;
    for (const v of value) {
      const err = checkValue(field, "eq", v);
      if (err) return err;
    }
    return null;
  }
  if (type === "number") return typeof value === "number" && Number.isFinite(value) ? null : `${field}: value must be a number`;
  if (type === "boolean") return typeof value === "boolean" ? null : `${field}: value must be true or false`;
  if (type === "country")
    return typeof value === "string" && (COUNTRIES as readonly string[]).includes(value)
      ? null
      : `${field}: no country "${String(value)}" in the data; valid countries are ${COUNTRIES.join(", ")}`;
  return typeof value === "string" && (CATEGORIES as readonly string[]).includes(value)
    ? null
    : `category: no category "${String(value)}"; valid categories are ${CATEGORIES.join(", ")}`;
};

// Every LLM-supplied Rule passes through here. Errors are returned as data, never thrown.
export const validateRule = (input: unknown): { ok: true; rule: Rule } | { ok: false; errors: string[] } => {
  if (!isRecord(input)) return { ok: false, errors: ["rule must be an object with conditions and action"] };
  const errors: string[] = [];
  const { conditions, action } = input;
  if (!ACTIONS.includes(action as Action)) errors.push(`action must be one of ${ACTIONS.join(", ")}`);
  if (!Array.isArray(conditions) || conditions.length === 0) errors.push("rule needs at least one condition");
  else if (conditions.length > MAX_CONDITIONS) errors.push(`rule may have at most ${MAX_CONDITIONS} conditions`);
  else {
    for (const c of conditions) {
      if (!isRecord(c)) {
        errors.push("each condition must be an object with field, op, value");
        continue;
      }
      if (typeof c.field !== "string" || !Object.hasOwn(FIELD_TYPES, c.field)) {
        errors.push(`unknown field "${String(c.field)}"; valid fields are ${Object.keys(FIELD_TYPES).join(", ")}`);
        continue;
      }
      const field = c.field as Field;
      const ops = OPS_BY_TYPE[FIELD_TYPES[field]];
      if (!ops.includes(c.op as Op)) {
        errors.push(`${field}: op "${String(c.op)}" is not valid; use one of ${ops.join(", ")}`);
        continue;
      }
      const err = checkValue(field, c.op as Op, c.value);
      if (err) errors.push(err);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  // Rebuilt from checked parts only: no caller keys survive, and the id never collides with a live Rule.
  return {
    ok: true,
    rule: {
      id: "candidate",
      name: typeof input.name === "string" ? input.name.slice(0, MAX_NAME) : "candidate",
      conditions: (conditions as Condition[]).map(({ field, op, value }) => ({ field, op, value })),
      action: action as Action,
    },
  };
};
