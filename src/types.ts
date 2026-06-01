/**
 * Shared domain types.
 *
 * Pipeline shape (see docs/domain-model.md):
 *   TargetUrl -> PageSnapshot -> ParsedPage -> AnalyzerReport[] -> LLMReadinessScore
 */

export type Severity = "pass" | "warn" | "fail" | "info";

export type Category = "metadata" | "structured-data" | "content" | "integrity";

/** A single observation produced by an analyzer. */
export interface Finding {
  /** Stable machine-readable id, e.g. "metadata.canonical.missing". */
  id: string;
  category: Category;
  severity: Severity;
  /** One-line human-readable summary. */
  message: string;
  /** Optional supporting detail (value found, mismatch, etc). */
  detail?: string;
}

/** Output of one analyzer: its findings plus the points it contributes. */
export interface AnalyzerReport {
  category: Category;
  findings: Finding[];
  /** Points earned, 0..possible. */
  earned: number;
  /** Maximum points this analyzer can contribute to the total. */
  possible: number;
}

export interface LlmsTxtResult {
  present: boolean;
  url: string;
  statusCode?: number;
}

/** Raw fetched page plus side artifacts. Network-facing layer output. */
export interface PageSnapshot {
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  html: string;
  /** ISO-8601 timestamp of when the fetch completed. */
  fetchedAt: string;
  llmsTxt: LlmsTxtResult;
}

export interface Heading {
  level: number;
  text: string;
}

/** Normalized, network-free view of the page produced by the parser. */
export interface ParsedPage {
  title: string | null;
  metaDescription: string | null;
  canonicalUrl: string | null;
  /** Raw content of <meta name="robots">, if any. */
  robots: string | null;
  headings: Heading[];
  /** Collapsed visible text content of <body>. */
  visibleText: string;
  /** Parsed JSON-LD blocks. Untyped until validated by analyzers. */
  jsonLd: unknown[];
  /** Heuristic: a visible FAQ-like structure was detected. */
  faqVisible: boolean;
}

export interface CategoryScore {
  category: Category;
  earned: number;
  possible: number;
}

export interface LLMReadinessScore {
  /** Rounded total, 0..100. */
  total: number;
  byCategory: CategoryScore[];
}

export interface AuditResult {
  url: string;
  finalUrl: string;
  fetchedAt: string;
  score: LLMReadinessScore;
  findings: Finding[];
}
