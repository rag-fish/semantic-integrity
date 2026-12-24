import { analyzeAgentStandards } from "./analyze/analyzeAgentStandards.js";
import { analyzeAiAccess, edgeBlockAdvisory } from "./analyze/analyzeAiAccess.js";
import { analyzeContent } from "./analyze/analyzeContent.js";
import { detectPageType } from "./analyze/detectPageType.js";
import { analyzeIntegrity } from "./analyze/analyzeIntegrity.js";
import { analyzeLlmsTxt } from "./analyze/analyzeLlmsTxt.js";
import { analyzeParity } from "./analyze/analyzeParity.js";
import { analyzeMetadata } from "./analyze/analyzeMetadata.js";
import { analyzeStructuredData } from "./analyze/analyzeStructuredData.js";
import { FetchError, isEdgeRefusal } from "./fetch/fetchErrors.js";
import { fetchPage, fetchRobotsTxt, validateUrl, type FetchOptions } from "./fetch/fetchPage.js";
import { notesForPage, parseLlmsTxt } from "./parse/parseLlmsTxt.js";
import { parsePage } from "./parse/parsePage.js";
import { computeScore, verdictOf } from "./score/score.js";
import { SCHEMA_VERSION, type AuditResult, type FetchedResource, type Finding, type PageSnapshot, type ParsedPage } from "./types.js";

export type { AuditResult, Finding, LLMReadinessScore, PageSnapshot } from "./types.js";
export { SCHEMA_VERSION } from "./types.js";
export { validateUrl } from "./fetch/fetchPage.js";
export { FetchError } from "./fetch/fetchErrors.js";
export { PageLimitError } from "./parse/loadHtml.js";

/**
 * Audit a live URL: fetch, parse, analyze, score.
 * If the site's edge refuses the page (403/429), robots.txt is still read so
 * the thrown FetchError can carry the edge-block advisory when AI agents are
 * invited by robots.txt but may be refused the same way.
 */
export async function audit(rawUrl: string, options: FetchOptions = {}): Promise<AuditResult> {
  const url = validateUrl(rawUrl);
  let snapshot: PageSnapshot;
  try {
    snapshot = await fetchPage(url, options);
  } catch (error) {
    if (error instanceof FetchError && isEdgeRefusal(error)) {
      const advisory = await edgeBlockAdvisoryFor(url, options);
      if (advisory !== null) error.advisories.push(advisory);
    }
    throw error;
  }
  return auditSnapshot(snapshot);
}

/** Read robots.txt after a refused page fetch and return the edge-block advisory, if it applies. */
export async function edgeBlockAdvisoryFor(url: URL, options: FetchOptions = {}): Promise<string | null> {
  const robotsTxt = await fetchRobotsTxt(url, options);
  return edgeBlockAdvisory(analyzeAiAccess({ robotsTxt, pageUrl: url.toString(), llmsTxtPresent: false }));
}

/**
 * Pure audit over an already-fetched snapshot. No network.
 * This is the seam used by tests and by any caller that supplies its own HTML.
 */
export function auditSnapshot(snapshot: PageSnapshot): AuditResult {
  const parsed = parsePage(snapshot.html, { stylesheets: readStylesheets(snapshot).map((sheet) => sheet.body ?? ""), isRead: readLookup(snapshot) });
  const pageType = detectPageType(parsed, snapshot.finalUrl);

  const reports = [
    analyzeMetadata(parsed, snapshot),
    analyzeStructuredData(parsed, pageType.type),
    analyzeContent(parsed),
    analyzeIntegrity(parsed, pageType.type),
    analyzeParity({ parsed, llmsTxtNotes: llmsTxtNotesFor(snapshot) }),
  ];

  const score = computeScore(reports);
  return {
    schemaVersion: SCHEMA_VERSION,
    verdict: verdictOf(score),
    url: snapshot.requestedUrl,
    finalUrl: snapshot.finalUrl,
    fetchedAt: snapshot.fetchedAt,
    pageType,
    score,
    findings: reports.flatMap((r) => r.findings),
    advisories: renderingAdvisories(parsed),
    parity: { layers: summarizeLayers(parsed) },
    aiAccess: analyzeAiAccess({
      robotsTxt: snapshot.robotsTxt,
      pageUrl: snapshot.finalUrl,
      llmsTxtPresent: snapshot.llmsTxt.present,
    }),
    standards: [
      ...offlineNotice(snapshot),
      ...analyzeLlmsTxt(snapshot),
      ...analyzeAgentStandards(parsed, snapshot.ucpProfile),
    ],
  };
}

/** In an offline audit, name the site files that were not supplied (and so not checked). */
function offlineNotice(snapshot: PageSnapshot): Finding[] {
  if (!snapshot.offline) return [];
  const unchecked = [
    snapshot.llmsTxt.checked === false ? "llms.txt (--llms-txt)" : null,
    snapshot.robotsTxt === undefined ? "robots.txt (--robots-txt)" : null,
    snapshot.ucpProfile === undefined ? "/.well-known/ucp (--ucp-profile)" : null,
  ].filter((name): name is string => name !== null);
  if (unchecked.length === 0) return [];
  return [
    {
      id: "standards.offline-not-checked",
      category: "standards",
      severity: "info",
      message: "Not checked (offline): site files were not supplied",
      detail: unchecked.join(", "),
    },
  ];
}

/** Non-scoring notice when the static HTML likely misses client-rendered content. */
function renderingAdvisories(parsed: ParsedPage): string[] {
  if (!parsed.renderingHint.likelyClientRendered) return [];
  return [
    "This page looks client-rendered (CSR/SPA). The static HTML audited here " +
      "may be missing content that only appears after JavaScript runs, so the " +
      "score can understate the page. Signals: " +
      parsed.renderingHint.signals.join("; ") +
      ".",
  ];
}

/** The linked stylesheets that were fetched successfully. */
function readStylesheets(snapshot: PageSnapshot): FetchedResource[] {
  return (snapshot.stylesheets ?? []).filter((sheet) => sheet.statusCode !== undefined && sheet.statusCode < 300 && sheet.body !== undefined);
}

/** Tells whether the sheet that an href names is one of them. */
function readLookup(snapshot: PageSnapshot): (href: string) => boolean {
  const read = new Set(readStylesheets(snapshot).map(({ url }) => url));
  return (href) => {
    try {
      return read.has(new URL(href, snapshot.finalUrl).toString());
    } catch {
      // Browsers load nothing from it either.
      return true;
    }
  };
}

/** llms.txt notes describing the audited URL, if llms.txt lists it. */
function llmsTxtNotesFor(snapshot: PageSnapshot): string[] {
  const { llmsTxt } = snapshot;
  if (!llmsTxt.present || llmsTxt.body === undefined) return [];
  return notesForPage(parseLlmsTxt(llmsTxt.body, llmsTxt.url), snapshot.finalUrl);
}

function summarizeLayers(parsed: ParsedPage): AuditResult["parity"]["layers"] {
  return parsed.hiddenBlocks.map((block) => ({
    kind: block.kind,
    where: block.where,
    words: block.text.split(/\s+/).filter(Boolean).length,
    ...(block.nonProse ? { nonProse: true } : {}),
    ...(block.uiChrome ? { uiChrome: true } : {}),
  }));
}
