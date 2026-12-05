/**
 * Deterministic fact extraction for Representation Parity (ADR-0004).
 *
 * HEURISTIC: regular expressions over English-language text. Favors precision
 * over recall. Facts in unusual formats (prices in words, non-English month
 * names) are missed rather than guessed.
 */

import { isProse } from "../text/prose.js";

export type Availability = "in-stock" | "out-of-stock" | "preorder";

export type Fact =
  | { kind: "price"; amount: number; currency: string | null; raw: string }
  | { kind: "availability"; value: Availability; raw: string }
  | { kind: "date"; value: string; raw: string }
  | { kind: "quantity"; value: string; raw: string };

const CURRENCY_ALIASES: Record<string, string> = {
  "€": "EUR",
  "$": "USD",
  "us$": "USD",
  "£": "GBP",
  "¥": "JPY",
  "円": "JPY",
  yen: "JPY",
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
};

const CURRENCY_CODES = "USD|EUR|GBP|JPY|CHF|CAD|AUD|CNY|SEK|NOK|DKK";
const PREFIX_CURRENCY = `US\\$|[€$£¥]|\\b(?:${CURRENCY_CODES})\\b`;
const SUFFIX_CURRENCY = `[€円]|\\b(?:${CURRENCY_CODES}|yen|dollars?|euros?)\\b`;
// Thousands separators: comma, period, no-break space (U+00A0) or a plain
// space (NFKC turns the narrow no-break space U+202F into one).
const AMOUNT = "\\d{1,3}(?:[,.\\u00a0 ]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?";
const PRICE = new RegExp(
  `(?:(${PREFIX_CURRENCY})\\s?(${AMOUNT})(?![\\d])|(?<![\\d.,])(${AMOUNT})\\s?(${SUFFIX_CURRENCY}))`,
  "gi",
);

/**
 * English phrases need word boundaries; Japanese has no spaces, so its
 * phrases are matched as written. 入荷待ち ("awaiting restock") is out of
 * stock; 取り寄せ ("ordered from the supplier") is a back order, which this
 * tool groups with pre-orders, as schema.org BackOrder is.
 */
const OUT_OF_STOCK =
  /\b(?:out of stock|sold out|not in stock|currently unavailable|no longer available)\b|在庫切れ|在庫なし|売り切れ|売切れ|入荷待ち/gi;
const IN_STOCK = /\b(?:in stock|available now)\b|在庫あり|残りわずか/gi;
const PREORDER = /\bpre-?order\b|予約受付中|取り寄せ/gi;

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const MONTH_NAME = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})/g;
const MONTH_DAY_YEAR = new RegExp(`\\b${MONTH_NAME}\\.? (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})\\b`, "gi");
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2}) ${MONTH_NAME}\\.? (\\d{4})\\b`, "gi");

/**
 * Number (at most 3 decimal places), optional space, unit. "in" and "m" are
 * left out on purpose: "5 in stock" and "5 m" are too ambiguous.
 */
const QUANTITY =
  /(?<![\d.,])(\d+(?:[.,]\d{1,3})?)(?![\d.,]\d)(\s?)(cm|mm|km|kg|mg|g|ml|l|litres?|liters?|oz|lbs?|inch(?:es)?|ft|%|mah|gb|tb|mb|kw|w|v|ghz|hz|mp|hours?|hrs?|days?|months?|years?)(?![a-z\d])/gi;
/**
 * Single-letter units that collide with SVG path commands and widget data
 * ("23.4709L 29.3391V"): accepted only as a separate token in prose.
 */
const AMBIGUOUS_SINGLE_LETTER_UNITS = new Set(["l", "v"]);
/** A token such as "29.3391V" or "42mP,": a number with letters glued on. */
const GLUED_NUMBER_TOKEN = /^\d+(?:[.,]\d+)?[a-z%]+[.,;:]?$/i;
/** Characters scanned on each side of a match to find its neighbor tokens. */
const DATA_RUN_WINDOW = 40;
/** Units legitimately written with a lowercase-to-uppercase change. */
const MIXED_CASE_UNITS = new Set(["mAh", "kW"]);

const UNIT_ALIASES: Record<string, string> = {
  lbs: "lb",
  litre: "l",
  litres: "l",
  liter: "l",
  liters: "l",
  inches: "inch",
  hours: "hour",
  hrs: "hour",
  hr: "hour",
  days: "day",
  months: "month",
  years: "year",
};

/** Every fact the heuristics can find in free text. */
export function extractTextFacts(text: string): Fact[] {
  return [...extractPrices(text), ...extractAvailability(text), ...extractDates(text), ...extractQuantities(text)];
}

export function extractPrices(text: string): Fact[] {
  const facts: Fact[] = [];
  for (const match of normalizeWidth(text).matchAll(PRICE)) {
    const symbol = match[1] ?? match[4] ?? "";
    const amount = parseAmount(match[2] ?? match[3] ?? "");
    if (amount === null) continue;
    facts.push({ kind: "price", amount, currency: normalizeCurrency(symbol), raw: match[0] });
  }
  return facts;
}

/** Out-of-stock phrases are removed first so "not in stock" never reads as "in stock". */
export function extractAvailability(text: string): Fact[] {
  const facts: Fact[] = [];
  const normalized = normalizeWidth(text);
  for (const match of normalized.matchAll(OUT_OF_STOCK)) facts.push(availability("out-of-stock", match[0]));
  const remaining = normalized.replace(OUT_OF_STOCK, " ");
  for (const match of remaining.matchAll(IN_STOCK)) facts.push(availability("in-stock", match[0]));
  for (const match of remaining.matchAll(PREORDER)) facts.push(availability("preorder", match[0]));
  return facts;
}

export function extractDates(text: string): Fact[] {
  const facts: Fact[] = [];
  for (const m of text.matchAll(ISO_DATE)) {
    const value = isoDate(m[1], m[2], m[3]);
    if (value) facts.push({ kind: "date", value, raw: m[0] });
  }
  for (const m of text.matchAll(MONTH_DAY_YEAR)) {
    const value = isoDate(m[3], monthNumber(m[1]), m[2]);
    if (value) facts.push({ kind: "date", value, raw: m[0] });
  }
  for (const m of text.matchAll(DAY_MONTH_YEAR)) {
    const value = isoDate(m[3], monthNumber(m[2]), m[1]);
    if (value) facts.push({ kind: "date", value, raw: m[0] });
  }
  return facts;
}

export function extractQuantities(text: string): Fact[] {
  const facts: Fact[] = [];
  let prose: boolean | undefined;
  const isProseText = () => (prose ??= isProse(text));
  for (const match of text.matchAll(QUANTITY)) {
    const rawUnit = match[3] ?? "";
    const spaced = match[2] !== "";
    if (/[a-z][A-Z]/.test(rawUnit) && !MIXED_CASE_UNITS.has(rawUnit)) continue;
    if (AMBIGUOUS_SINGLE_LETTER_UNITS.has(rawUnit.toLowerCase()) && !(spaced && isProseText())) continue;
    if (!spaced && inDataRun(text, match.index, match.index + match[0].length)) continue;
    const number = Number((match[1] ?? "").replace(",", "."));
    const unit = rawUnit.toLowerCase();
    facts.push({ kind: "quantity", value: `${number}${UNIT_ALIASES[unit] ?? unit}`, raw: match[0] });
  }
  return facts;
}

/**
 * A glued quantity ("42mp") next to another glued number+letters token is
 * part of a data run (coordinates, path data), not a measurement.
 */
function inDataRun(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - DATA_RUN_WINDOW), start).trimEnd().split(/\s+/).pop() ?? "";
  const after = text.slice(end, end + DATA_RUN_WINDOW).trimStart().split(/\s+/)[0] ?? "";
  return GLUED_NUMBER_TOKEN.test(before) || GLUED_NUMBER_TOKEN.test(after);
}

/** Map schema.org / Open Graph availability values ("InStock", "oos", URLs) to ours. */
export function normalizeAvailability(value: string): Availability | null {
  const key = value.toLowerCase().replace(/^https?:\/\/schema\.org\//, "").replace(/[\s_-]/g, "");
  if (["instock", "limitedavailability", "onlineonly", "instoreonly"].includes(key)) return "in-stock";
  if (["outofstock", "oos", "soldout", "discontinued"].includes(key)) return "out-of-stock";
  if (["preorder", "presale", "backorder"].includes(key)) return "preorder";
  return null;
}

/** Parse "1,850.00", "1.850,00", "1 850" or "19,99" into a number. */
export function parseAmount(raw: string): number | null {
  const compact = normalizeWidth(raw).replace(/[\s\u00a0]/g, "");
  const lastSeparator = Math.max(compact.lastIndexOf(","), compact.lastIndexOf("."));
  if (lastSeparator === -1) return toNumber(compact);

  const decimals = compact.length - lastSeparator - 1;
  const isDecimal = decimals !== 3;
  const integerPart = compact.slice(0, isDecimal ? lastSeparator : compact.length).replace(/[,.]/g, "");
  const fraction = isDecimal ? compact.slice(lastSeparator + 1) : "";
  return toNumber(fraction ? `${integerPart}.${fraction}` : integerPart);
}

/**
 * Unicode compatibility normalization (NFKC): full-width "￥２９９，２００" and
 * "（税込）" become "¥299,200" and "(税込)", and the narrow no-break space used
 * as a thousands separator ("1 234,56 €") becomes a plain space.
 */
export function normalizeWidth(text: string): string {
  return text.normalize("NFKC");
}

/** Normalize an ISO-like date string ("2026-03-05T10:00Z") to YYYY-MM-DD. */
export function normalizeDate(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  return match ? isoDate(match[1], match[2], match[3]) : null;
}

function normalizeCurrency(symbol: string): string | null {
  const lower = symbol.toLowerCase();
  return CURRENCY_ALIASES[lower] ?? (symbol ? symbol.toUpperCase() : null);
}

function availability(value: Availability, raw: string): Fact {
  return { kind: "availability", value, raw };
}

function monthNumber(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const index = MONTHS.findIndex((month) => month.startsWith(name.toLowerCase().slice(0, 3)));
  return index === -1 ? undefined : String(index + 1);
}

function isoDate(year?: string, month?: string, day?: string): string | null {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function toNumber(value: string): number | null {
  const n = Number(value);
  return Number.isFinite(n) && value !== "" ? n : null;
}
