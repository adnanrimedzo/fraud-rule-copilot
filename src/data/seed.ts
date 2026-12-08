// Deterministic synthetic history: 28 days, about 20k Transactions, about 1.5% fraud.
// Planted patterns (evals depend on them; change only with Adnan's OK):
//   card_testing      new account + new card, bursts of < 5 EUR digital goods. CURRENT_RULES catches it (R1).
//   account_takeover  old account, new device, foreign IP, electronics 400-1499 EUR. CURRENT_RULES misses it.
//   gift_card_burst   existing card, 4-6 gift cards of 50-150 EUR at night, 6-9 min apart. Missed.
//   frequent_traveller  legitimate decoy: foreign IP on half their purchases, a few new-device electronics.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Category, type PlantedPattern, type Transaction } from "./types.ts";

export const SEED = 42;
export const DEFAULT_PATH = "data/transactions.json";
const START = Date.UTC(2026, 10, 9); // Mon 9 Nov 2026
const DAYS = 28;
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

const N_CUSTOMERS = 2_500;
const N_LEGIT = 19_700;
const TRAVELLER_SHARE = 0.05;
const N_TRAVELLER_ELECTRONICS = 10;
const N_CARD_TESTING_ATTACKS = 20;
const N_ACCOUNT_TAKEOVER = 60;
const N_GIFT_CARD_BURSTS = 15;

const COUNTRIES = ["ES", "TR", "GB", "DE", "FR", "IT", "NL", "US", "BR", "NG"] as const;
const HOME_WEIGHTS = [40, 25, 15, 10, 10, 0, 0, 0, 0, 0];
const HOUR_WEIGHTS = [1, 0.5, 0.3, 0.3, 0.3, 0.5, 1, 2, 3, 4, 5, 5, 6, 5, 5, 5, 5, 6, 7, 7, 6, 4, 3, 2];
const CATEGORY_WEIGHTS: Record<Category, number> = {
  groceries: 30,
  food_delivery: 20,
  fashion: 15,
  digital_goods: 12,
  gift_cards: 8,
  electronics: 8,
  travel: 7,
};
const AMOUNT_RANGE: Record<Category, [number, number]> = {
  groceries: [8, 120],
  food_delivery: [12, 60],
  fashion: [20, 300],
  digital_goods: [2, 60],
  gift_cards: [10, 200],
  electronics: [50, 1800],
  travel: [80, 1200],
};

// mulberry32: tiny seeded PRNG, so a fresh clone regenerates identical data.
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

interface Customer {
  id: string;
  home: string;
  createdDay: number; // relative to START, negative = before the window
  cards: { id: string; createdDay: number }[];
  traveller: boolean;
}

// Fields derived after all rows exist (id, velocity) are filled in by finalize().
type Draft = Omit<Transaction, "id" | "txn_count_card_10m" | "hour" | "ts" | "country_mismatch" | "card_age_days" | "account_age_days"> & {
  at: number;
  cardCreatedDay: number;
  accountCreatedDay: number;
};

export const generateTransactions = (seed: number = SEED): Transaction[] => {
  const r = prng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const chance = (p: number) => r() < p;
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const weighted = <T>(xs: readonly T[], ws: readonly number[]): T => {
    let x = r() * ws.reduce((a, b) => a + b, 0);
    for (let i = 0; i < xs.length; i++) if ((x -= ws[i] ?? 0) < 0) return xs[i] as T;
    return xs[xs.length - 1] as T;
  };
  const money = (lo: number, hi: number) => Math.round((lo + (hi - lo) * r() ** 2) * 100) / 100;
  const foreign = (home: string) => pick(COUNTRIES.filter((c) => c !== home));
  const timeAt = (day: number, hour: number) => START + day * DAY_MS + hour * 3_600_000 + int(0, 3_599) * 1000;

  const customers: Customer[] = Array.from({ length: N_CUSTOMERS }, (_, i) => {
    const createdDay = -int(1, 1500);
    const nCards = chance(0.3) ? 2 : 1;
    return {
      id: `cus_${String(i + 1).padStart(4, "0")}`,
      home: weighted(COUNTRIES, HOME_WEIGHTS),
      createdDay,
      cards: Array.from({ length: nCards }, (_, k) => ({
        id: `card_${String(i + 1).padStart(4, "0")}_${k + 1}`,
        createdDay: createdDay + int(0, Math.max(0, -createdDay - 1)),
      })),
      traveller: chance(TRAVELLER_SHARE),
    };
  });
  const established = customers.filter((c) => c.createdDay < -180 && !c.traveller);
  const travellers = customers.filter((c) => c.traveller);
  const drafts: Draft[] = [];

  const draft = (
    c: Customer,
    card: { id: string; createdDay: number },
    at: number,
    fields: Pick<Draft, "amount_eur" | "category" | "ip_country" | "device_new" | "is_fraud" | "planted_pattern"> & {
      merchant_country?: string;
    },
  ) => {
    drafts.push({
      customer_id: c.id,
      card_id: card.id,
      card_country: c.home,
      merchant_country: fields.merchant_country ?? fields.ip_country,
      at,
      cardCreatedDay: card.createdDay,
      accountCreatedDay: c.createdDay,
      ...fields,
    });
  };

  // Legitimate traffic.
  for (let i = 0; i < N_LEGIT; i++) {
    const c = pick(customers);
    const category = weighted(Object.keys(CATEGORY_WEIGHTS) as Category[], Object.values(CATEGORY_WEIGHTS));
    const abroad = c.traveller ? chance(0.5) : chance(0.015);
    const ip = abroad ? foreign(c.home) : c.home;
    draft(c, pick(c.cards), timeAt(int(0, DAYS - 1), weighted([...HOUR_WEIGHTS.keys()], HOUR_WEIGHTS)), {
      amount_eur: money(...AMOUNT_RANGE[category]),
      category,
      ip_country: ip,
      merchant_country: chance(0.85) ? ip : c.home,
      device_new: chance(0.03),
      is_fraud: false,
      planted_pattern: abroad && c.traveller ? "frequent_traveller" : null,
    });
  }
  // Decoy: travellers who bought electronics abroad on a new phone. Looks like account takeover, is not.
  for (let i = 0; i < N_TRAVELLER_ELECTRONICS; i++) {
    const c = pick(travellers);
    draft(c, pick(c.cards), timeAt(int(0, DAYS - 1), int(9, 21)), {
      amount_eur: money(400, 1400),
      category: "electronics",
      ip_country: foreign(c.home),
      device_new: true,
      is_fraud: false,
      planted_pattern: "frequent_traveller",
    });
  }

  // card_testing: a fresh account adds a fresh card and probes it with tiny purchases.
  for (let a = 0; a < N_CARD_TESTING_ATTACKS; a++) {
    const day = int(0, DAYS - 1);
    const attacker: Customer = {
      id: `cus_x${String(a + 1).padStart(3, "0")}`,
      home: pick(COUNTRIES),
      createdDay: day,
      cards: [{ id: `card_x${String(a + 1).padStart(3, "0")}`, createdDay: day }],
      traveller: false,
    };
    const ip = chance(0.5) ? foreign(attacker.home) : attacker.home;
    let at = timeAt(day, int(0, 23));
    for (let k = 0, n = int(6, 9); k < n; k++, at += int(20, 80) * 1000) {
      draft(attacker, attacker.cards[0]!, at, {
        amount_eur: money(0.5, 4.99),
        category: "digital_goods",
        ip_country: ip,
        device_new: true,
        is_fraud: true,
        planted_pattern: "card_testing",
      });
    }
  }
  // account_takeover: stolen credentials on an established account, kept under the R2 review threshold.
  for (let i = 0; i < N_ACCOUNT_TAKEOVER; i++) {
    const c = pick(established);
    draft(c, pick(c.cards), timeAt(int(0, DAYS - 1), int(0, 23)), {
      amount_eur: money(400, 1499),
      category: "electronics",
      ip_country: foreign(c.home),
      device_new: true,
      is_fraud: true,
      planted_pattern: "account_takeover",
    });
  }
  // gift_card_burst: night-time cash-out, spaced to stay under the R1 velocity window.
  for (let b = 0; b < N_GIFT_CARD_BURSTS; b++) {
    const c = pick(established);
    const card = pick(c.cards);
    const device_new = chance(0.5);
    const ip = chance(0.3) ? foreign(c.home) : c.home;
    let at = timeAt(int(0, DAYS - 1), int(1, 3));
    for (let k = 0, n = int(4, 6); k < n; k++, at += int(6, 9) * MIN_MS) {
      draft(c, card, at, {
        amount_eur: money(50, 150),
        category: "gift_cards",
        ip_country: ip,
        device_new,
        is_fraud: true,
        planted_pattern: "gift_card_burst",
      });
    }
  }

  return finalize(drafts);
};

const finalize = (drafts: Draft[]): Transaction[] => {
  const sorted = [...drafts].sort((a, b) => a.at - b.at || a.card_id.localeCompare(b.card_id));
  // Velocity: transactions on the same card in the 10 minutes up to and including this one.
  const velocity = new Map<Draft, number>();
  for (const list of Map.groupBy(sorted, (d) => d.card_id).values()) {
    let lo = 0;
    list.forEach((d, i) => {
      while (d.at - list[lo]!.at > 10 * MIN_MS) lo++;
      velocity.set(d, i - lo + 1);
    });
  }
  return sorted.map(({ at, cardCreatedDay, accountCreatedDay, ...d }, i) => {
    const day = (at - START) / DAY_MS;
    return {
      id: `tx_${String(i + 1).padStart(5, "0")}`,
      ts: new Date(at).toISOString(),
      customer_id: d.customer_id,
      card_id: d.card_id,
      amount_eur: d.amount_eur,
      category: d.category,
      merchant_country: d.merchant_country,
      card_country: d.card_country,
      ip_country: d.ip_country,
      country_mismatch: d.card_country !== d.ip_country,
      device_new: d.device_new,
      card_age_days: Math.max(0, Math.floor(day - cardCreatedDay)),
      account_age_days: Math.max(0, Math.floor(day - accountCreatedDay)),
      hour: new Date(at).getUTCHours(),
      txn_count_card_10m: velocity.get(sorted[i]!) ?? 1,
      is_fraud: d.is_fraud,
      planted_pattern: d.planted_pattern as PlantedPattern | null,
    };
  });
};

// Reads the dataset, generating it on first run. Rows are frozen: nothing may mutate history.
export const loadTransactions = (path: string = DEFAULT_PATH): readonly Transaction[] => {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(generateTransactions()));
  }
  const rows = JSON.parse(readFileSync(path, "utf8")) as Transaction[];
  for (const row of rows) Object.freeze(row);
  return Object.freeze(rows);
};

if (import.meta.main) {
  const rows = generateTransactions();
  mkdirSync(dirname(DEFAULT_PATH), { recursive: true });
  writeFileSync(DEFAULT_PATH, JSON.stringify(rows));
  console.log(`wrote ${rows.length} transactions to ${DEFAULT_PATH}`);
}
