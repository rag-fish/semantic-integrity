import { analyzeAgentStandards } from "./analyze/analyzeAgentStandards.js";
import { analyzeAiAccess } from "./analyze/analyzeAiAccess.js";
import { analyzeContent } from "./analyze/analyzeContent.js";
import { detectPageType } from "./analyze/detectPageType.js";
import { analyzeIntegrity } from "./analyze/analyzeIntegrity.js";
import { analyzeLlmsTxt } from "./analyze/analyzeLlmsTxt.js";
import { analyzeParity } from "./analyze/analyzeParity.js";
import { analyzeMetadata } from "./analyze/analyzeMetadata.js";
import { analyzeStructuredData } from "./analyze/analyzeStructuredData.js";
import { fetchPage, validateUrl, type FetchOptions } from "./fetch/fetchPage.js";
import { notesForPage, parseLlmsTxt } from "./parse/parseLlmsTxt.js";
import { parsePage } from "./parse/parsePage.js";
import { computeScore } from "./score/score.js";
import type { AuditResult, PageSnapshot } from "./types.js";

export type { AuditResult, Finding, LLMReadinessScore, PageSnapshot } from "./types.js";
export { validateUrl } from "./fetch/fetchPage.js";

/** Audit a live URL: fetch, parse, analyze, score. */
export async function audit(rawUrl: string, options: FetchOptions = {}): Promise<AuditResult> {
  const url = validateUrl(rawUrl);
  const snapshot = await fetchPage(url, options);
  return auditSnapshot(snapshot);
}

/**
 * Pure audit over an already-fetched snapshot. No network.
 * This is the seam used by tests and by any caller that supplies its own HTML.
 */
export function auditSnapshot(snapshot: PageSnapshot): AuditResult {
  const parsed = parsePage(snapshot.html);
  const pageType = detectPageType(parsed, snapshot.finalUrl);

  const reports = [
    analyzeMetadata(parsed, snapshot),
    analyzeStructuredData(parsed, pageType.type),
    analyzeContent(parsed),
    analyzeIntegrity(parsed, pageType.type),
    analyzeParity({ parsed, llmsTxtNotes: llmsTxtNotesFor(snapshot) }),
  ];

  const advisories: string[] = [];
  if (parsed.renderingHint.likelyClientRendered) {
    advisories.push(
      "This page looks client-rendered (CSR/SPA). The static HTML audited here " +
        "may be missing content that only appears after JavaScript runs, so the " +
        "score can understate the page. Signals: " +
        parsed.renderingHint.signals.join("; ") +
        ".",
    );
  }

  return {
    url: snapshot.requestedUrl,
    finalUrl: snapshot.finalUrl,
    fetchedAt: snapshot.fetchedAt,
    pageType,
    score: computeScore(reports),
    findings: reports.flatMap((r) => r.findings),
    advisories,
    aiAccess: analyzeAiAccess({
      robotsTxt: snapshot.robotsTxt,
      pageUrl: snapshot.finalUrl,
      llmsTxtPresent: snapshot.llmsTxt.present,
    }),
    standards: [...analyzeLlmsTxt(snapshot), ...analyzeAgentStandards(parsed, snapshot.ucpProfile)],
  };
}

/** llms.txt notes describing the audited URL, if llms.txt lists it. */
function llmsTxtNotesFor(snapshot: PageSnapshot): string[] {
  const { llmsTxt } = snapshot;
  if (!llmsTxt.present || llmsTxt.body === undefined) return [];
  return notesForPage(parseLlmsTxt(llmsTxt.body, llmsTxt.url), snapshot.finalUrl);
}
