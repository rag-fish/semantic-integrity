import * as cheerio from "cheerio";
import type { Heading, ParsedPage } from "../types.js";

/**
 * Parse raw HTML into a normalized, network-free ParsedPage.
 * Pure function: given the same HTML it always returns the same result, which
 * makes every downstream analyzer trivially unit-testable without the network.
 */
export function parsePage(html: string): ParsedPage {
  const $ = cheerio.load(html);

  const title = textOrNull($("head > title").first().text());
  const metaDescription = attrOrNull($('meta[name="description"]').attr("content"));
  const canonicalUrl = attrOrNull($('link[rel="canonical"]').attr("href"));
  const robots = attrOrNull($('meta[name="robots"]').attr("content"));

  const headings = extractHeadings($);
  const jsonLd = extractJsonLd($);

  // Remove non-visible nodes before reading body text.
  $("script, style, noscript, template").remove();
  const visibleText = collapseWhitespace($("body").text());

  const faqVisible = detectVisibleFaq($, headings);

  return { title, metaDescription, canonicalUrl, robots, headings, visibleText, jsonLd, faqVisible };
}

function extractHeadings($: cheerio.CheerioAPI): Heading[] {
  const headings: Heading[] = [];
  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const level = Number(el.tagName.slice(1));
    const text = collapseWhitespace($(el).text());
    if (text) headings.push({ level, text });
  });
  return headings;
}

/** Parse every <script type="application/ld+json"> block, skipping invalid JSON. */
function extractJsonLd($: cheerio.CheerioAPI): unknown[] {
  const blocks: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      // Malformed JSON-LD is itself a signal; the structured-data analyzer
      // reports the absence of valid blocks rather than throwing here.
    }
  });
  return blocks;
}

/**
 * Heuristic detection of a visible FAQ section. Intentionally simple and
 * transparent: <details>/<summary> accordions or multiple question-like
 * headings are the common patterns.
 */
function detectVisibleFaq($: cheerio.CheerioAPI, headings: Heading[]): boolean {
  if ($("details > summary").length >= 2) return true;
  const questionHeadings = headings.filter((h) => h.text.trimEnd().endsWith("?"));
  return questionHeadings.length >= 2;
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function attrOrNull(value: string | undefined): string | null {
  if (value === undefined) return null;
  return textOrNull(value);
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
