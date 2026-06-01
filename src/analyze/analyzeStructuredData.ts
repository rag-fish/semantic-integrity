import type { AnalyzerReport, Finding, ParsedPage } from "../types.js";
import { flattenNodes, hasType, typesOf } from "../schema/jsonld.js";

const CATEGORY = "structured-data" as const;
const POSSIBLE = 30;

/** schema.org types that signal a semantically rich, machine-readable page. */
const RICH_TYPES = ["organization", "offer", "faqpage", "breadcrumblist", "website", "article"];

/**
 * Structured data analyzer (30 pts).
 * Rewards valid JSON-LD, a Product entity, and additional schema.org richness.
 */
export function analyzeStructuredData(parsed: ParsedPage): AnalyzerReport {
  const findings: Finding[] = [];
  let earned = 0;

  const nodes = flattenNodes(parsed.jsonLd);

  if (nodes.length > 0) {
    earned += 10;
    findings.push(pass("structured.jsonld", `Valid JSON-LD found (${nodes.length} node(s))`));
  } else {
    findings.push(fail("structured.jsonld", "No valid JSON-LD found"));
  }

  const hasProduct = nodes.some((node) => hasType(node, "Product"));
  if (hasProduct) {
    earned += 10;
    findings.push(pass("structured.product", "Product schema found"));
  } else {
    findings.push(warn("structured.product", "No Product schema found"));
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

/** Distinct rich schema.org types present across all nodes. */
function collectRichTypes(nodes: ReturnType<typeof flattenNodes>): string[] {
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
