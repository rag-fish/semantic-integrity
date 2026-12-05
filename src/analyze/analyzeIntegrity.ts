import type { AnalyzerReport, Finding, PageType, ParsedPage } from "../types.js";
import {
  flattenNodes,
  hasType,
  primaryProduct,
  productOffers,
  productProperty,
  typesOf,
  type JsonLdNode,
} from "../schema/jsonld.js";

const CATEGORY = "integrity" as const;
const NAME_POINTS = 10;
const PROVENANCE_POINTS = 5;
const CLAIM_POINTS = 5;

/** Entity types whose headline/name is checked against the visible page (ADR-0006). */
const NAMED_ENTITY_TYPES: Partial<Record<PageType, readonly string[]>> = {
  article: ["article", "newsarticle", "blogposting", "report", "scholarlyarticle"],
  docs: ["techarticle", "apireference", "article", "webpage"],
};

/**
 * Integrity analyzer (up to 20 pts, depending on page type).
 * Checks that structured claims are grounded in visible content and that the
 * page carries provenance. Type-specific checks follow ADR-0006: a check that
 * does not apply to the page type is dropped from `possible`, not scored zero.
 *
 * | Check (pts)          | product         | article       | docs           | category/other |
 * | name consistency (10)| Product.name    | headline      | headline/name  | dropped        |
 * | provenance (5)       | + brand/seller  | yes           | yes            | yes            |
 * | claim (5)            | offers present  | datePublished | dropped        | dropped        |
 */
export function analyzeIntegrity(parsed: ParsedPage, pageType: PageType): AnalyzerReport {
  const findings: Finding[] = [];
  const nodes = flattenNodes(parsed.jsonLd);
  let earned = 0;
  let possible = PROVENANCE_POINTS;

  if (pageType === "product" || NAMED_ENTITY_TYPES[pageType]) {
    possible += NAME_POINTS;
    earned += checkName(expectedName(nodes, pageType), parsed.visibleText, pageType, findings);
  }

  const provenance = provenanceOf(nodes, pageType);
  if (provenance !== null) {
    earned += PROVENANCE_POINTS;
    findings.push(pass("integrity.provenance", `Provenance signal present (${provenance})`));
  } else {
    const expected = pageType === "product" ? "organization, author, publisher, named brand or seller" : "organization, author, or publisher";
    findings.push(fail("integrity.provenance", `Weak provenance: no ${expected}`));
  }

  if (pageType === "product") {
    possible += CLAIM_POINTS;
    earned += checkOffers(nodes, findings);
  } else if (pageType === "article") {
    possible += CLAIM_POINTS;
    earned += checkDatePublished(nodes, findings);
  }

  return { category: CATEGORY, findings, earned, possible };
}

/** The structured name this page type should show visibly, if declared. */
function expectedName(nodes: JsonLdNode[], pageType: PageType): string | null {
  if (pageType === "product") {
    const name = primaryProduct(nodes)?.node["name"];
    return typeof name === "string" && name.trim() ? name.trim() : null;
  }
  const types = NAMED_ENTITY_TYPES[pageType] ?? [];
  const entity = nodes.find((node) => typesOf(node).some((type) => types.includes(type)));
  const value = entity?.["headline"] ?? entity?.["name"];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function checkName(name: string | null, visibleText: string, pageType: PageType, findings: Finding[]): number {
  const entity = pageType === "product" ? "Product name" : `${capitalize(pageType)} headline`;
  if (name === null) {
    findings.push(warn("integrity.name-match", `No ${entity.toLowerCase()} to verify against visible content`));
    return 0;
  }
  if (visibleText.toLowerCase().includes(name.toLowerCase())) {
    findings.push(pass("integrity.name-match", `${entity} is consistent (structured ↔ visible)`, name));
    return NAME_POINTS;
  }
  findings.push(fail("integrity.name-match", `Structured ${entity.toLowerCase()} not found in visible content`, name));
  return 0;
}

function checkOffers(nodes: JsonLdNode[], findings: Finding[]): number {
  const product = primaryProduct(nodes);
  if (product !== null && productOffers(product).length > 0) {
    findings.push(pass("integrity.offers", "Offer/price data present"));
    return CLAIM_POINTS;
  }
  findings.push(warn("integrity.offers", "No Offer/price data in structured product"));
  return 0;
}

function checkDatePublished(nodes: JsonLdNode[], findings: Finding[]): number {
  const types = NAMED_ENTITY_TYPES.article ?? [];
  const article = nodes.find((node) => typesOf(node).some((type) => types.includes(type)));
  if (typeof article?.["datePublished"] === "string") {
    findings.push(pass("integrity.date-published", "Article declares datePublished", article["datePublished"]));
    return CLAIM_POINTS;
  }
  findings.push(warn("integrity.date-published", "Article has no datePublished"));
  return 0;
}

/**
 * Who stands behind the page. Every page type accepts an Organization node,
 * an author or a publisher. A product page also accepts its named brand
 * (Brand/Organization) or an offer's seller: on a brand's own store that is
 * the provenance a shopper relies on (ADR-0006 addendum B). Articles keep
 * the stricter rule, since a brand does not author an article.
 */
function provenanceOf(nodes: JsonLdNode[], pageType: PageType): string | null {
  if (nodes.some((node) => hasType(node, "Organization") || node["author"] !== undefined || node["publisher"] !== undefined)) {
    return "organization/author/publisher";
  }
  if (pageType !== "product") return null;
  const product = primaryProduct(nodes);
  if (product === null) return null;
  if (namedParty(productProperty(product, "brand"), ["brand", "organization"])) return "named brand";
  const sellers = productOffers(product).map((offer) => offer["seller"]);
  return sellers.some((seller) => namedParty(seller, ["organization", "person"])) ? "offer seller" : null;
}

/** A JSON-LD node of one of `types` that carries a non-empty name. */
function namedParty(value: unknown, types: string[]): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const node = value as JsonLdNode;
  const name = node["name"];
  return typesOf(node).some((type) => types.includes(type)) && typeof name === "string" && name.trim() !== "";
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function pass(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "pass", message, detail };
}
function warn(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "warn", message, detail };
}
function fail(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "fail", message, detail };
}
