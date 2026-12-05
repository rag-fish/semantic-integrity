/**
 * Parser for llms.txt (https://llmstxt.org/, proposal v2.1, checked 2026-12-05).
 *
 * Spec structure, in order: optional BOM; an H1 (the only required section);
 * an optional blockquote summary; an optional "Base URL:" line; free markdown
 * blocks (H1 and H2 are reserved); then H2 sections each holding an optional
 * summary and a "file list" of `- [name](url): optional notes` items.
 *
 * Pure: text in, structure out. Conformance verdicts live in the analyzer.
 */

export interface LlmsTxtLink {
  name: string;
  url: string;
  notes: string | null;
  /** Absolute http(s) URL, or null when the link cannot be resolved to one. */
  resolvedUrl: string | null;
  line: number;
}

export interface LlmsTxtSection {
  title: string;
  line: number;
  links: LlmsTxtLink[];
  /** List items that lack the required `[name](url)` hyperlink. */
  malformedItems: number;
}

export interface LlmsTxtDocument {
  title: string | null;
  /** Non-blank, non-comment content found before the H1. */
  contentBeforeTitle: boolean;
  /** H1 headings after the first (H1 is reserved for the title). */
  extraH1Count: number;
  summary: string | null;
  baseUrl: string | null;
  sections: LlmsTxtSection[];
}

const H1 = /^#\s+(.+?)\s*#*\s*$/;
const H2 = /^##\s+(.+?)\s*#*\s*$/;
const LIST_ITEM = /^\s*[-*+]\s+(.*)$/;
const LINK_ITEM = /^\[([^\]]+)\]\(\s*<?([^)\s>]+)>?\s*\)(?:\s*:\s*(.*))?$/;
const BASE_URL = /^Base URL:\s*(\S+)\s*$/i;
const CODE_FENCE = /^\s*(```|~~~)/;

export function parseLlmsTxt(text: string, fileUrl: string): LlmsTxtDocument {
  const doc: LlmsTxtDocument = {
    title: null,
    contentBeforeTitle: false,
    extraH1Count: 0,
    summary: null,
    baseUrl: null,
    sections: [],
  };
  const preamble: PreambleState = { summaryLines: [], summaryClosed: false };
  let inCode = false;

  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  lines.forEach((raw, index) => {
    const lineNumber = index + 1;
    if (CODE_FENCE.test(raw)) {
      inCode = !inCode;
      return;
    }
    if (inCode || raw.trim() === "") return;

    if (doc.title === null) {
      readBeforeTitle(doc, raw);
      return;
    }
    if (H1.test(raw)) {
      doc.extraH1Count += 1;
      return;
    }
    const h2 = H2.exec(raw);
    if (h2) {
      doc.sections.push({ title: h2[1] ?? "", line: lineNumber, links: [], malformedItems: 0 });
      return;
    }
    const currentSection = doc.sections.at(-1);
    if (currentSection) {
      readSectionLine(currentSection, raw, lineNumber, doc.baseUrl ?? fileUrl);
      return;
    }
    readPreamble(doc, raw, preamble);
  });

  doc.summary = preamble.summaryLines.length > 0 ? preamble.summaryLines.join(" ") : null;
  return doc;
}

function readBeforeTitle(doc: LlmsTxtDocument, raw: string): void {
  const h1 = H1.exec(raw);
  if (h1) {
    doc.title = h1[1] ?? "";
    return;
  }
  // HTML comments are tolerated before the title; anything else is not.
  if (!/^\s*<!--.*-->\s*$/.test(raw)) doc.contentBeforeTitle = true;
}

interface PreambleState {
  summaryLines: string[];
  /** The summary is the blockquote right after the H1; any other block ends it. */
  summaryClosed: boolean;
}

/** Lines between the H1 and the first H2: blockquote summary and Base URL. */
function readPreamble(doc: LlmsTxtDocument, raw: string, state: PreambleState): void {
  const base = BASE_URL.exec(raw.trim());
  if (base && doc.baseUrl === null) {
    const value = base[1] ?? "";
    // The spec says parsers append a trailing "/" when it is missing.
    doc.baseUrl = value.endsWith("/") ? value : `${value}/`;
    return;
  }
  const quote = /^\s*>\s?(.*)$/.exec(raw);
  if (quote && !state.summaryClosed) {
    state.summaryLines.push((quote[1] ?? "").trim());
    return;
  }
  state.summaryClosed = true;
}

function readSectionLine(section: LlmsTxtSection, raw: string, lineNumber: number, base: string): void {
  const item = LIST_ITEM.exec(raw);
  if (!item) return; // Section summary paragraphs are free text.
  const link = LINK_ITEM.exec((item[1] ?? "").trim());
  if (!link) {
    section.malformedItems += 1;
    return;
  }
  const url = link[2] ?? "";
  section.links.push({
    name: link[1] ?? "",
    url,
    notes: link[3]?.trim() || null,
    resolvedUrl: resolveHttpUrl(url, base),
    line: lineNumber,
  });
}

/** Resolve a link against the base; only http(s) results count as resolved. */
export function resolveHttpUrl(url: string, base: string): string | null {
  try {
    const resolved = new URL(url, base);
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved.toString() : null;
  } catch {
    return null;
  }
}

/** Every link across all sections, in document order. */
export function allLinks(doc: LlmsTxtDocument): LlmsTxtLink[] {
  return doc.sections.flatMap((section) => section.links);
}

/**
 * Notes of every link that points at the given page, counting the spec's
 * markdown variants (page.md, index.html.md) as the same page.
 */
export function notesForPage(doc: LlmsTxtDocument, pageUrl: string): string[] {
  const target = pageKey(pageUrl);
  return allLinks(doc)
    .filter((link) => link.resolvedUrl !== null && pageKey(link.resolvedUrl) === target)
    .map((link) => link.notes)
    .filter((notes): notes is string => notes !== null);
}

/** Origin + path with ".md", "index.html" and trailing "/" removed. */
function pageKey(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname
      .replace(/\.md$/, "")
      .replace(/\/index(\.html?)?$/, "/")
      .replace(/\/$/, "");
    return `${parsed.origin}${path}`;
  } catch {
    return url;
  }
}
