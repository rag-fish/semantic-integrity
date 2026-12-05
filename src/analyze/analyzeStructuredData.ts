import type { AnalyzerReport, Finding, PageType, ParsedPage } from "../types.js";
import { flattenNodes, typesOf, type JsonLdNode } from "../schema/jsonld.js";

const CATEGORY = "structured-data" as const;
const POSSIBLE = 30;

/** schema.org types that signal a semantically rich, machine-readable page. */
const RICH_TYPES = ["organization", "offer", "faqpage", "breadcrumblist", "website", "article"];

/**
 * The primary entity each page type should declare (ADR-0006). `null` means
 * any typed entity that carries a name, since "other" pages have no single
 * expected type.
 */
const PRIMARY_TYPES: Record<PageType, readonly string[] | null> = {
  product: ["product", "productgroup"],
  article: ["article", "newsarticle", "blogposting", "report", "scholarlyarticle"],
  docs: ["techarticle", "apireference", "article", "webpage"],
  category: ["collectionpage", "itemlist", "offercatalog", "searchresultspage"],
  other: null,
};

/**
 * Structured data analyzer (30 pts).
 * Rewards valid JSON-LD (10), the primary entity expected for the page type
 * (10), and additional schema.org richness (10).
 */
export function analyzeStructuredData(parsed: ParsedPage, pageType: PageType): AnalyzerReport {
  const findings: Finding[] = [];
  let earned = 0;

  const nodes = flattenNodes(parsed.jsonLd);

  if (nodes.length > 0) {
    earned += 10;
    findings.push(pass("structured.jsonld", `Valid JSON-LD found (${nodes.length} node(s))`));
  } else {
    findings.push(fail("structured.jsonld", "No valid JSON-LD found"));
  }

  const primary = findPrimaryEntity(nodes, pageType);
  const expected = PRIMARY_TYPES[pageType]?.join(" / ") ?? "a named entity";
  if (primary) {
    earned += 10;
    findings.push(pass("structured.primary-entity", `Primary entity for a ${pageType} page found`, typesOf(primary).join(", ")));
  } else {
    findings.push(warn("structured.primary-entity", `No primary entity for a ${pageType} page (expected ${expected})`));
  }

  const richTypes = collectRichTypes(nodes);
  if (richTypes.length >= 2) {
    earned += 10;
    findings.push(pass("structured.richness", "Rich schema coverage", richTypes.join(", ")));
  } else if (richTypes.length === 1) {
    earned += 5;
    findings.push(warn("structured.richness", "Limited schema coverage", richTypes.join(", ")));
  } else {
    findings.push(warn("structured.richness", "No supporting schema entities (Organization, Offer, FAQ...)"));
  }

  return { category: CATEGORY, findings, earned, possible: POSSIBLE };
}

function findPrimaryEntity(nodes: JsonLdNode[], pageType: PageType): JsonLdNode | undefined {
  const expected = PRIMARY_TYPES[pageType];
  if (expected === null) {
    return nodes.find((node) => typesOf(node).length > 0 && typeof node["name"] === "string");
  }
  return nodes.find((node) => typesOf(node).some((type) => expected.includes(type)));
}

/** Distinct rich schema.org types present across all nodes. */
function collectRichTypes(nodes: JsonLdNode[]): string[] {
  const found = new Set<string>();
  for (const node of nodes) {
    for (const type of typesOf(node)) {
      if (RICH_TYPES.includes(type)) found.add(type);
    }
  }
  return [...found];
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
