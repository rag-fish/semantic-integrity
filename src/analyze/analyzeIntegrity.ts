import type { AnalyzerReport, Finding, PageType, ParsedPage } from "../types.js";
import { findByType, flattenNodes, hasType, productNodeSchema, typesOf, type JsonLdNode } from "../schema/jsonld.js";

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
 * | provenance (5)       | yes             | yes           | yes            | yes            |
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

  if (hasProvenance(nodes)) {
    earned += PROVENANCE_POINTS;
    findings.push(pass("integrity.provenance", "Provenance signal present (organization/author/publisher)"));
  } else {
    findings.push(fail("integrity.provenance", "Weak provenance: no organization, author, or publisher"));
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
    const product = productNodeSchema.safeParse(findByType(nodes, "Product"));
    return product.success ? (product.data.name ?? null) : null;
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
  const product = productNodeSchema.safeParse(findByType(nodes, "Product"));
  if (product.success && product.data.offers !== undefined) {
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

function hasProvenance(nodes: JsonLdNode[]): boolean {
  return nodes.some(
    (node) =>
      hasType(node, "Organization") ||
      node["author"] !== undefined ||
      node["publisher"] !== undefined,
  );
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
