import type { AnalyzerReport, Finding, PageSnapshot, ParsedPage } from "../types.js";

const CATEGORY = "metadata" as const;
const POSSIBLE = 22;
const LLMS_TXT_POINTS = 2;

/**
 * Metadata analyzer (22 pts).
 * Basic crawl/citation hygiene: title, description, canonical, indexability,
 * and the emerging llms.txt convention.
 *
 * Signal maturity note: title/description/canonical/robots are established,
 * widely-honored signals (5 pts each). llms.txt is an emerging community
 * convention not yet honored by major LLM providers, so it is weighted lower
 * (2 pts) to avoid overstating its current impact. See docs/architecture.md.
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

  let possible = POSSIBLE;
  if (snapshot.llmsTxt.checked === false) {
    // Offline and not supplied: unknown, so its 2 points leave the budget.
    possible -= LLMS_TXT_POINTS;
    findings.push(info("metadata.llmstxt", "llms.txt not checked (offline; pass --llms-txt to include it)"));
  } else if (snapshot.llmsTxt.present) {
    earned += LLMS_TXT_POINTS;
    findings.push(pass("metadata.llmstxt", "llms.txt found (emerging convention)", snapshot.llmsTxt.url));
  } else {
    findings.push(warn("metadata.llmstxt", "No llms.txt (emerging convention; not yet honored by major LLMs)", snapshot.llmsTxt.url));
  }

  return { category: CATEGORY, findings, earned, possible };
}

function pass(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "pass", message, detail };
}
function info(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "info", message, detail };
}
function warn(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "warn", message, detail };
}
function fail(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "fail", message, detail };
}
