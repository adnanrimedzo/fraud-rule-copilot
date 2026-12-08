// Domain types. Evals and the seed's planted patterns depend on these: change only with Adnan's OK.

export const CATEGORIES = [
  "electronics",
  "gift_cards",
  "groceries",
  "travel",
  "fashion",
  "food_delivery",
  "digital_goods",
] as const;
export type Category = (typeof CATEGORIES)[number];

// Every country that occurs in the data (home, card, IP or merchant).
export const COUNTRIES = ["ES", "TR", "GB", "DE", "FR", "IT", "NL", "US", "BR", "NG"] as const;

// Ground-truth label of how a Transaction was generated. "frequent_traveller" is a legitimate decoy.
export type PlantedPattern = "card_testing" | "account_takeover" | "gift_card_burst" | "frequent_traveller";

export interface Transaction {
  id: string; // "tx_00001", ordered by time
  ts: string; // ISO 8601, UTC
  customer_id: string;
  card_id: string;
  amount_eur: number;
  category: Category;
  merchant_country: string; // ISO 3166 alpha-2
  card_country: string;
  ip_country: string;
  country_mismatch: boolean; // card_country !== ip_country
  device_new: boolean; // first time this device is seen for the customer
  card_age_days: number;
  account_age_days: number;
  hour: number; // 0-23, UTC treated as local time
  txn_count_card_10m: number; // transactions on this card in the 10 minutes up to and including this one
  // Ground truth. is_fraud reaches the model only via explain_transaction(include_outcome=true)
  // or back-test aggregates. planted_pattern never reaches the model: it is for tests and evals only.
  is_fraud: boolean;
  planted_pattern: PlantedPattern | null;
}

// Fields a Condition may test. Ground-truth fields are deliberately absent.
export const FIELD_TYPES = {
  amount_eur: "number",
  category: "category",
  merchant_country: "country",
  card_country: "country",
  ip_country: "country",
  country_mismatch: "boolean",
  device_new: "boolean",
  card_age_days: "number",
  account_age_days: "number",
  hour: "number",
  txn_count_card_10m: "number",
} as const satisfies Record<string, "number" | "boolean" | "category" | "country">;
export type Field = keyof typeof FIELD_TYPES;

export type Op = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in";

export interface Condition {
  field: Field;
  op: Op;
  value: number | string | boolean | string[];
}

export type Action = "review" | "block";

// A Rule fires when all of its Conditions hold.
export interface Rule {
  id: string;
  name: string;
  conditions: Condition[];
  action: Action;
}

export type Ruleset = readonly Rule[];

export interface Decision {
  outcome: "approve" | "review" | "block";
  fired: { rule_id: string; action: Action }[];
}
