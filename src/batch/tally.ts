import type { UrlSource } from "../localSnapshot.js";
import type { AuditResult, Severity } from "../types.js";

/**
 * One audited page, or one that could not be audited, in a batch.
 * `urlSource` says where the page's URL came from: a listed URL (live
 * batches), the --base-url mapping, or the page's canonical.
 */
export type BatchItem =
  | { source: string; urlSource: UrlSource; result: AuditResult }
  | { source: string; error: BatchError };

export interface BatchError {
  /** FetchError kind, "io" for an unreadable file, "too-large", "too-deep" (ADR-0008), "too-many-copies" (ADR-0009), or "skipped" (after a 429, or no URL). */
  kind: string;
  message: string;
  advisories: string[];
  /** Refused with 401/403/429, timed out, or skipped after a 429. */
  blocked?: boolean;
}

/** What the summary keeps of a page: a few fields, never the parsed page. */
export interface BatchRow {
  source: string;
  url: string | null;
  urlSource: UrlSource | null;
  pageType: string | null;
  score: number | null;
  verdict: "PASS" | "FAIL" | "ERROR";
  /** Up to 3 most severe non-passing finding ids, or the error message. */
  top: string[];
}

export interface BatchSummary {
  pages: number;
  audited: number;
  pass: number;
  fail: number;
  errors: number;
  /** Errors that look like bot protection or rate limiting (live batches). */
  blocked: number;
  /** Distinct non-scoring advisories raised by failed pages (e.g. the edge-block note). */
  advisories: string[];
  failUnder: number | null;
  belowFailUnder: number;
  scores: { min: number; median: number; mean: number; max: number } | null;
  distribution: { range: string; pages: number }[];
  /** Finding ids (warn, fail, critical) by the number of pages they appear on. */
  topFindings: { id: string; pages: number }[];
  /** Audited pages per origin of their URL, most pages first. */
  origins: { origin: string; pages: number }[];
}

/** Running totals; memory grows by one small row per page. */
export interface Tally {
  rows: BatchRow[];
  findingPages: Map<string, number>;
  origins: Map<string, number>;
  blocked: number;
  advisories: Set<string>;
}

const TOP_PER_PAGE = 3;
const TOP_FINDINGS = 5;
const RANK: Record<Severity, number> = { critical: 0, fail: 1, warn: 2, info: 3, pass: 4 };
const NOTEWORTHY: ReadonlySet<Severity> = new Set(["critical", "fail", "warn"]);
const BUCKETS: [string, number, number][] = [
  ["0–19", 0, 19],
  ["20–39", 20, 39],
  ["40–59", 40, 59],
  ["60–79", 60, 79],
  ["80–100", 80, 100],
];

export function newTally(): Tally {
  return { rows: [], findingPages: new Map(), origins: new Map(), blocked: 0, advisories: new Set() };
}

export function addToTally(tally: Tally, item: BatchItem): BatchRow {
  const row = "result" in item ? auditedRow(item.source, item.urlSource, item.result) : errorRow(item.source, item.error);
  tally.rows.push(row);
  if ("error" in item) {
    if (item.error.blocked) tally.blocked += 1;
    for (const advisory of item.error.advisories) tally.advisories.add(advisory);
  }
  if ("result" in item) {
    const ids = new Set(item.result.findings.filter((f) => NOTEWORTHY.has(f.severity)).map((f) => f.id));
    for (const id of ids) tally.findingPages.set(id, (tally.findingPages.get(id) ?? 0) + 1);
    const origin = new URL(item.result.finalUrl).origin;
    tally.origins.set(origin, (tally.origins.get(origin) ?? 0) + 1);
  }
  return row;
}

function auditedRow(source: string, urlSource: UrlSource, result: AuditResult): BatchRow {
  const ranked = result.findings
    .filter((f) => NOTEWORTHY.has(f.severity))
    .sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return {
    source,
    url: result.finalUrl,
    urlSource,
    pageType: result.pageType.type,
    score: result.score.total,
    verdict: result.verdict,
    top: [...new Set(ranked.map((f) => f.id))].slice(0, TOP_PER_PAGE),
  };
}

function errorRow(source: string, error: BatchError): BatchRow {
  const top = [`${error.kind}: ${error.message}`];
  return { source, url: null, urlSource: null, pageType: null, score: null, verdict: "ERROR", top };
}

export function summarize(tally: Tally, failUnder: number | null): BatchSummary {
  const scores = tally.rows.map((row) => row.score).filter((score): score is number => score !== null);
  return {
    pages: tally.rows.length,
    audited: scores.length,
    pass: tally.rows.filter((row) => row.verdict === "PASS").length,
    fail: tally.rows.filter((row) => row.verdict === "FAIL").length,
    errors: tally.rows.filter((row) => row.verdict === "ERROR").length,
    blocked: tally.blocked,
    advisories: [...tally.advisories],
    failUnder,
    belowFailUnder: failUnder === null ? 0 : scores.filter((score) => score < failUnder).length,
    scores: scoreStats(scores),
    distribution: BUCKETS.map(([range, low, high]) => ({
      range,
      pages: scores.filter((score) => score >= low && score <= high).length,
    })),
    topFindings: [...tally.findingPages]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, TOP_FINDINGS)
      .map(([id, pages]) => ({ id, pages })),
    origins: [...tally.origins]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([origin, pages]) => ({ origin, pages })),
  };
}

function scoreStats(scores: number[]): BatchSummary["scores"] {
  if (scores.length === 0) return null;
  const sorted = [...scores].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  return { min: sorted[0] ?? 0, median, mean: Math.round(mean * 10) / 10, max: sorted.at(-1) ?? 0 };
}

/** 2 if any page could not be audited, else 1 if any FAIL or score under --fail-under, else 0. */
export function batchExitCode(summary: BatchSummary): 0 | 1 | 2 {
  if (summary.errors > 0) return 2;
  if (summary.fail > 0 || summary.belowFailUnder > 0) return 1;
  return 0;
}
