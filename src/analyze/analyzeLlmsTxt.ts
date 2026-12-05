import { allLinks, parseLlmsTxt, type LlmsTxtDocument } from "../parse/parseLlmsTxt.js";
import type { Finding, PageSnapshot } from "../types.js";

const CATEGORY = "standards" as const;

/** Show at most this many offending links in a finding's detail. */
const MAX_LISTED = 5;

/**
 * llms.txt conformance (non-scoring, ADR-0005).
 * Checks the file against the llmstxt.org proposal v2.1. Presence itself keeps
 * its 2-point weight in the metadata analyzer; nothing here touches the score.
 */
export function analyzeLlmsTxt(snapshot: PageSnapshot): Finding[] {
  const findings: Finding[] = [];
  const { llmsTxt } = snapshot;

  if (llmsTxt.present && llmsTxt.body !== undefined) {
    findings.push(...checkDocument(llmsTxt.body, llmsTxt.url));
    findings.push(...checkLinkReachability(snapshot));
  }

  if (snapshot.llmsFullTxt?.statusCode !== undefined && isSuccess(snapshot.llmsFullTxt.statusCode)) {
    findings.push(
      info(
        "standards.llms-full-txt",
        "llms-full.txt present (community convention; not defined by the llms.txt spec)",
        snapshot.llmsFullTxt.url,
      ),
    );
  }

  return findings;
}

function checkDocument(body: string, fileUrl: string): Finding[] {
  if (/^\s*(<!doctype html|<html)/i.test(body)) {
    return [
      fail(
        "standards.llmstxt.html",
        "llms.txt is served as HTML, not markdown (likely a soft 404 or catch-all route)",
        fileUrl,
      ),
    ];
  }

  const doc = parseLlmsTxt(body, fileUrl);
  const findings = [...checkTitle(doc), ...checkSections(doc), ...checkLinkSyntax(doc)];

  if (doc.summary === null) {
    findings.push(info("standards.llmstxt.summary", "No blockquote summary after the H1 (optional in the spec)"));
  }
  if (!findings.some((f) => f.severity === "fail" || f.severity === "warn")) {
    findings.unshift(
      pass(
        "standards.llmstxt.structure",
        "llms.txt follows the llmstxt.org v2.1 structure",
        `${doc.sections.length} section(s), ${allLinks(doc).length} link(s)`,
      ),
    );
  }
  return findings;
}

function checkTitle(doc: LlmsTxtDocument): Finding[] {
  const findings: Finding[] = [];
  if (doc.title === null) {
    findings.push(fail("standards.llmstxt.h1", "Missing H1 title (the only required section of llms.txt)"));
    return findings;
  }
  if (doc.contentBeforeTitle) {
    findings.push(warn("standards.llmstxt.h1-first", "Content appears before the H1 title; the H1 must come first"));
  }
  if (doc.extraH1Count > 0) {
    findings.push(
      warn("standards.llmstxt.h1-reserved", `${doc.extraH1Count} extra H1 heading(s); H1 is reserved for the title`),
    );
  }
  return findings;
}

function checkSections(doc: LlmsTxtDocument): Finding[] {
  if (doc.sections.length === 0) {
    return [info("standards.llmstxt.sections", "No H2 file-list sections (allowed, but nothing for agents to follow)")];
  }
  const findings: Finding[] = [];
  const empty = doc.sections.filter((s) => s.links.length === 0).map((s) => s.title);
  if (empty.length > 0) {
    findings.push(warn("standards.llmstxt.empty-section", "H2 section(s) without a file list", listed(empty)));
  }
  const malformed = doc.sections.reduce((sum, s) => sum + s.malformedItems, 0);
  if (malformed > 0) {
    findings.push(
      warn(
        "standards.llmstxt.list-item",
        `${malformed} list item(s) lack the required [name](url) hyperlink`,
      ),
    );
  }
  return findings;
}

function checkLinkSyntax(doc: LlmsTxtDocument): Finding[] {
  const unresolved = allLinks(doc).filter((link) => link.resolvedUrl === null);
  if (unresolved.length === 0) return [];
  return [
    warn(
      "standards.llmstxt.link-unresolvable",
      `${unresolved.length} link(s) cannot be resolved to an http(s) URL`,
      listed(unresolved.map((l) => `${l.url} (line ${l.line})`)),
    ),
  ];
}

function checkLinkReachability(snapshot: PageSnapshot): Finding[] {
  const checks = snapshot.llmsLinkChecks;
  if (checks === undefined || checks.length === 0) return [];
  const broken = checks.filter((c) => !c.ok);
  if (broken.length === 0) {
    return [pass("standards.llmstxt.links", `Checked ${checks.length} listed link(s); all reachable`)];
  }
  return [
    warn(
      "standards.llmstxt.link-broken",
      `${broken.length} of ${checks.length} checked link(s) are broken or unreachable`,
      listed(broken.map((c) => `${c.url} (${c.statusCode ?? "network error"})`)),
    ),
  ];
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function listed(items: string[]): string {
  const shown = items.slice(0, MAX_LISTED).join(", ");
  return items.length > MAX_LISTED ? `${shown}, … (+${items.length - MAX_LISTED})` : shown;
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
