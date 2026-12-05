import {
  flattenNodes,
  primaryProduct,
  productOffers,
  productProperty,
  typesOf,
  type JsonLdNode,
} from "../schema/jsonld.js";
import type { HiddenBlockKind, ParsedPage } from "../types.js";
import {
  extractTextFacts,
  normalizeAvailability,
  normalizeDate,
  parseAmount,
  type Fact,
} from "./facts.js";

/**
 * A fact stated by one machine-facing layer, to be checked against the
 * visible page. `strict` claims must be visible; non-strict ones are commonly
 * left off the visible page in good faith (a JSON-LD datePublished, a stock
 * status), so their absence is noted but not penalized.
 */
export interface Claim {
  layer: string;
  fact: Fact;
  strict: boolean;
  /** From hidden UI chrome: reported as info at most, never a warning or contradiction. */
  infoOnly?: boolean;
}

/** Text-bearing name claims (brand, FAQ questions) checked by substring. */
export interface NameClaim {
  layer: string;
  kind: "brand" | "faq";
  value: string;
}

/** Hidden-block kinds whose text no person sees, so every claim in them is machine-only. */
export const MACHINE_ONLY_KINDS: ReadonlySet<HiddenBlockKind> = new Set([
  "hidden",
  "offscreen",
  "css-hidden",
  "sr-only",
  "noscript",
  "template",
  "comment",
  "script-text",
  "data-attribute",
]);

/** Claims from JSON-LD, meta tags, hidden blocks and llms.txt notes, deduplicated. */
export function collectClaims(parsed: ParsedPage, llmsTxtNotes: string[]): Claim[] {
  const nodes = flattenNodes(parsed.jsonLd);
  const claims = [
    ...jsonLdClaims(nodes),
    ...metaClaims(parsed.meta),
    ...hiddenBlockClaims(parsed),
    ...llmsTxtNotes.flatMap((note) => textClaims("llms.txt", note, ["price", "quantity"])),
  ];
  return dedupe(claims);
}

export function collectNameClaims(parsed: ParsedPage): NameClaim[] {
  const nodes = flattenNodes(parsed.jsonLd);
  const claims: NameClaim[] = [];
  const product = primaryProduct(nodes);
  const brand = product === null ? null : brandName(productProperty(product, "brand"));
  if (brand) claims.push({ layer: "json-ld Product.brand", kind: "brand", value: brand });

  for (const faq of nodes.filter((n) => typesOf(n).includes("faqpage"))) {
    for (const question of asArray(faq["mainEntity"])) {
      const name = isNode(question) ? question["name"] : undefined;
      if (typeof name === "string" && name.trim()) {
        claims.push({ layer: "json-ld FAQPage", kind: "faq", value: name.trim() });
      }
    }
  }
  return claims;
}

/** Offer prices from JSON-LD, as a list for the meta-vs-JSON-LD comparison. */
export function jsonLdOfferPrices(parsed: ParsedPage): Fact[] {
  return offerFacts(flattenNodes(parsed.jsonLd)).filter((fact) => fact.kind === "price");
}

function jsonLdClaims(nodes: JsonLdNode[]): Claim[] {
  const claims: Claim[] = offerFacts(nodes).map((fact) => ({
    layer: "json-ld Offer",
    fact,
    strict: fact.kind === "price",
  }));

  for (const node of nodes) {
    for (const key of ["datePublished", "dateModified"]) {
      const value = node[key];
      const date = typeof value === "string" ? normalizeDate(value) : null;
      if (date) claims.push({ layer: `json-ld ${key}`, fact: { kind: "date", value: date, raw: String(value) }, strict: false });
    }
  }

  const product = primaryProduct(nodes);
  const description = product === null ? undefined : productProperty(product, "description");
  if (typeof description === "string") {
    claims.push(...textClaims("json-ld Product.description", description, ["quantity"]));
  }
  return claims;
}

/** Price and availability facts from every Offer/AggregateOffer of the main product and its variants. */
function offerFacts(nodes: JsonLdNode[]): Fact[] {
  const product = primaryProduct(nodes);
  const offers = product === null ? [] : productOffers(product);
  const facts: Fact[] = [];
  for (const offer of offers) {
    const currency = typeof offer["priceCurrency"] === "string" ? offer["priceCurrency"].toUpperCase() : null;
    const specification = isNode(offer["priceSpecification"]) ? offer["priceSpecification"] : {};
    for (const raw of [offer["price"], offer["lowPrice"], offer["highPrice"], specification["price"]]) {
      const amount = typeof raw === "number" ? raw : typeof raw === "string" ? parseAmount(raw) : null;
      if (amount !== null) facts.push({ kind: "price", amount, currency, raw: `${raw} ${currency ?? ""}`.trim() });
    }
    const availability = typeof offer["availability"] === "string" ? normalizeAvailability(offer["availability"]) : null;
    if (availability) facts.push({ kind: "availability", value: availability, raw: String(offer["availability"]) });
  }
  return facts;
}

/** Open Graph product price tags (product:price:*, og:price:*). */
export function metaPriceClaims(meta: Record<string, string>): Claim[] {
  const claims: Claim[] = [];
  for (const prefix of ["product:price", "og:price"]) {
    const rawAmount = meta[`${prefix}:amount`] ?? "";
    const amount = parseAmount(rawAmount);
    if (amount === null) continue;
    const currency = meta[`${prefix}:currency`]?.toUpperCase() ?? null;
    const fact: Fact = { kind: "price", amount, currency, raw: `${rawAmount} ${currency ?? ""}`.trim() };
    claims.push({ layer: `meta ${prefix}:amount`, fact, strict: true });
  }
  return claims;
}

function metaClaims(meta: Record<string, string>): Claim[] {
  const claims: Claim[] = metaPriceClaims(meta);
  for (const key of ["product:availability", "og:availability"]) {
    const value = normalizeAvailability(meta[key] ?? "");
    if (value) claims.push({ layer: `meta ${key}`, fact: { kind: "availability", value, raw: meta[key] ?? "" }, strict: false });
  }
  for (const key of ["description", "og:description", "twitter:description"]) {
    const text = meta[key];
    if (text) claims.push(...textClaims(`meta ${key}`, text, ["price", "quantity"]));
  }
  return claims;
}

function hiddenBlockClaims(parsed: ParsedPage): Claim[] {
  return parsed.hiddenBlocks
    .filter((block) => (MACHINE_ONLY_KINDS.has(block.kind) || block.kind === "custom-tag") && !block.nonProse)
    .flatMap((block) =>
      textClaims(`${block.kind} ${block.where}`, block.text, ["price", "availability", "date", "quantity"]).map((claim) =>
        block.uiChrome ? { ...claim, strict: false, infoOnly: true } : claim,
      ),
    );
}

function textClaims(layer: string, text: string, kinds: Fact["kind"][]): Claim[] {
  return extractTextFacts(text).filter((fact) => kinds.includes(fact.kind)).map((fact) => ({ layer, fact, strict: true }));
}

function dedupe(claims: Claim[]): Claim[] {
  const seen = new Set<string>();
  return claims.filter((claim) => {
    const key = `${claim.layer}|${factKey(claim.fact)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Stable identity of a fact's value, used for deduplication and matching. */
export function factKey(fact: Fact): string {
  if (fact.kind === "price") return `price:${fact.amount.toFixed(2)}:${fact.currency ?? "?"}`;
  return `${fact.kind}:${fact.value}`;
}

function brandName(brand: unknown): string | null {
  if (typeof brand === "string") return brand.trim() || null;
  if (isNode(brand) && typeof brand["name"] === "string") return brand["name"].trim() || null;
  return null;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function isNode(value: unknown): value is JsonLdNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
