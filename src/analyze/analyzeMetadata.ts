import type { AnalyzerReport, Finding, PageSnapshot, ParsedPage } from "../types.js";

const CATEGORY = "metadata" as const;
const POSSIBLE = 25;

/**
 * Metadata analyzer (25 pts).
 * Basic crawl/citation hygiene: title, description, canonical, indexability,
 * and the emerging llms.txt convention.
 */
export function analyzeMetadata(parsed: ParsedPage, snapshot: PageSnapshot): AnalyzerReport {
  const findings: Finding[] = [];
  let earned = 0;

  if (parsed.title) {
    earned += 5;
    findings.push(pass("metadata.title", "Page title present", parsed.title));
  } else {
    findings.push(fail("metadata.title", "Missing <title>"));
  }

  if (parsed.metaDescription) {
    earned += 5;
    findings.push(pass("metadata.description", "Meta description present"));
  } else {
    findings.push(warn("metadata.description", "No meta description"));
  }

  if (parsed.canonicalUrl) {
    earned += 5;
    findings.push(pass("metadata.canonical", "Canonical URL present", parsed.canonicalUrl));
  } else {
    findings.push(warn("metadata.canonical", "No canonical URL"));
  }

  const robots = parsed.robots?.toLowerCase() ?? "";
  if (robots.includes("noindex")) {
    findings.push(fail("metadata.robots", "robots meta blocks indexing (noindex)", parsed.robots ?? ""));
  } else {
    earned += 5;
    findings.push(pass("metadata.robots", "Page is indexable"));
  }

  if (snapshot.llmsTxt.present) {
    earned += 5;
    findings.push(pass("metadata.llmstxt", "llms.txt found", snapshot.llmsTxt.url));
  } else {
    findings.push(warn("metadata.llmstxt", "No llms.txt", snapshot.llmsTxt.url));
  }

  return { category: CATEGORY, findings, earned, possible: POSSIBLE };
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
