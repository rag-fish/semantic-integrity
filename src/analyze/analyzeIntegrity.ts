import type { AnalyzerReport, Finding, ParsedPage } from "../types.js";
import { findByType, flattenNodes, hasType, productNodeSchema } from "../schema/jsonld.js";

const CATEGORY = "integrity" as const;
const POSSIBLE = 20;

/**
 * Integrity analyzer (20 pts).
 * Checks that structured claims are grounded in visible content and that the
 * page carries provenance. Product-centric for the MVP (target domain: luxury
 * e-commerce); pages without a Product entity cannot earn the consistency
 * points and are reported as such (see docs/architecture.md, limitations).
 */
export function analyzeIntegrity(parsed: ParsedPage): AnalyzerReport {
  const findings: Finding[] = [];
  let earned = 0;

  const nodes = flattenNodes(parsed.jsonLd);
  const productNode = findByType(nodes, "Product");
  const product = productNode ? productNodeSchema.safeParse(productNode) : undefined;

  // (10) Structured product name must appear in the visible text.
  if (product?.success && product.data.name) {
    const name = product.data.name;
    const visible = parsed.visibleText.toLowerCase();
    if (visible.includes(name.toLowerCase())) {
      earned += 10;
      findings.push(pass("integrity.name-match", "Product name is consistent (structured ↔ visible)", name));
    } else {
      findings.push(fail("integrity.name-match", "Structured product name not found in visible content", name));
    }
  } else {
    findings.push(warn("integrity.name-match", "No Product name to verify against visible content"));
  }

  // (5) Provenance: an Organization entity or an author/publisher field.
  if (hasProvenance(nodes)) {
    earned += 5;
    findings.push(pass("integrity.provenance", "Provenance signal present (organization/author/publisher)"));
  } else {
    findings.push(fail("integrity.provenance", "Weak provenance: no organization, author, or publisher"));
  }

  // (5) Commercial claim completeness: offers/price present in structured data.
  if (product?.success && product.data.offers !== undefined) {
    earned += 5;
    findings.push(pass("integrity.offers", "Offer/price data present"));
  } else {
    findings.push(warn("integrity.offers", "No Offer/price data in structured product"));
  }

  return { category: CATEGORY, findings, earned, possible: POSSIBLE };
}

function hasProvenance(nodes: ReturnType<typeof flattenNodes>): boolean {
  return nodes.some(
    (node) =>
      hasType(node, "Organization") ||
      node["author"] !== undefined ||
      node["publisher"] !== undefined,
  );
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
