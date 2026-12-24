import * as cheerio from "cheerio";
import type { Heading, ParsedPage, RenderingHint, WebMcpSignals } from "../types.js";
import { parseCssHidingRules } from "./cssHiding.js";
import { extractHiddenBlocks, extractMeta } from "./extractMachineLayers.js";
import { extractReferencePriceTexts } from "./referencePrices.js";
import { TEXT_BREAK } from "../text/readings.js";

/**
 * Elements that break a line when rendered. cheerio's .text() concatenates
 * adjacent elements with no whitespace ("€290</p><p>In stock" → "€290In stock"),
 * which hides word boundaries from every text heuristic downstream.
 */
const BLOCK_ELEMENTS =
  "p, div, li, dt, dd, h1, h2, h3, h4, h5, h6, td, th, tr, section, article, aside, header, footer, nav, main, summary, details, blockquote, figcaption, button, label, option";

/** Below this visible word count, body text is considered "thin". */
const THIN_CONTENT_WORDS = 50;

/**
 * Parse raw HTML into a normalized, network-free ParsedPage.
 * Pure function: given the same HTML it always returns the same result, which
 * makes every downstream analyzer trivially unit-testable without the network.
 */
export interface ParseOptions {
  /** Bodies of linked stylesheets; inline <style> blocks are always read. */
  stylesheets?: string[];
}

export function parsePage(html: string, options: ParseOptions = {}): ParsedPage {
  const $ = cheerio.load(html);

  const title = textOrNull($("head > title").first().text());
  const metaDescription = attrOrNull($('meta[name="description"]').attr("content"));
  const canonicalUrl = attrOrNull($('link[rel="canonical"]').attr("href"));
  const robots = attrOrNull($('meta[name="robots"]').attr("content"));

  const headings = extractHeadings($);
  const jsonLd = extractJsonLd($);

  // Collect client-rendering signals from the full DOM BEFORE scripts/noscript
  // are stripped below — that is where the framework fingerprints live.
  const frameworkSignals = collectFrameworkSignals($);
  const webMcp = collectWebMcpSignals($);

  $(BLOCK_ELEMENTS).after(TEXT_BREAK);
  $("br").after(" ");
  const meta = extractMeta($);
  // Collects machine-facing blocks and removes the hidden ones from the DOM,
  // so the visible text below is what a person actually sees.
  const inlineCss = $("style").map((_, el) => $(el).text()).get();
  const cssRules = parseCssHidingRules([...inlineCss, ...(options.stylesheets ?? [])]);
  const { hiddenBlocks, scanOnlyBlocks } = extractHiddenBlocks($, cssRules);

  $("script, style, noscript, template").remove();
  const visibleText = collapseWhitespace($("body").text());
  const referencePriceTexts = extractReferencePriceTexts($);

  const faqVisible = detectVisibleFaq($, headings);
  const renderingHint = assessRendering(frameworkSignals, visibleText);

  return {
    title,
    metaDescription,
    canonicalUrl,
    robots,
    headings,
    visibleText,
    referencePriceTexts,
    hiddenBlocks,
    scanOnlyBlocks,
    meta,
    jsonLd,
    faqVisible,
    renderingHint,
    webMcp,
  };
}

/**
 * Static WebMCP signals. Must run before scripts are removed. Attribute names
 * come from the WebMCP spec (iframe allow="tools") and its declarative-API
 * explainer (form toolname); see docs/standards-landscape.md.
 */
function collectWebMcpSignals($: cheerio.CheerioAPI): WebMcpSignals {
  const declarativeToolForms = $("form[toolname]")
    .map((_, el) => $(el).attr("toolname") ?? "")
    .get()
    .filter(Boolean);
  const toolsIframes = $("iframe[allow]").filter((_, el) => /(^|;)\s*tools(\s|;|$)/.test($(el).attr("allow") ?? "")).length;
  const imperativeRegistrationText = $("script:not([src])")
    .toArray()
    .some((el) => /modelContext\s*\.\s*registerTool\s*\(/.test($(el).contents().text()));
  return { declarativeToolForms, toolsIframes, imperativeRegistrationText };
}

/**
 * Look for fingerprints of client-side rendering frameworks and empty mount
 * nodes. Must run before scripts/noscript are removed from the DOM.
 */
function collectFrameworkSignals($: cheerio.CheerioAPI): string[] {
  const signals: string[] = [];

  if ($("script#__NEXT_DATA__").length > 0) signals.push("Next.js __NEXT_DATA__ payload");
  if ($("[ng-version]").length > 0) signals.push("Angular ng-version attribute");

  const inlineScripts = $("script:not([src])")
    .map((_, el) => $(el).contents().text())
    .get()
    .join("\n");
  if (/window\.__NUXT__/.test(inlineScripts)) signals.push("Nuxt __NUXT__ payload");
  if (/window\.__remixContext/.test(inlineScripts)) signals.push("Remix context payload");

  // A common SPA shell: a mount node that is present but empty pre-hydration.
  for (const selector of ["#root", "#app", "[data-reactroot]"]) {
    const node = $(selector).first();
    if (node.length > 0 && collapseWhitespace(node.text()).length === 0) {
      signals.push(`empty mount node "${selector}"`);
      break;
    }
  }

  const noscript = $("noscript").text().toLowerCase();
  if (/enable javascript|requires javascript|need to enable/.test(noscript)) {
    signals.push("noscript \"enable JavaScript\" notice");
  }

  return signals;
}

/**
 * Decide whether the page is likely client-rendered.
 * Conservative by design (favor precision): we only flag when a framework
 * fingerprint is present AND the visible body is thin. A framework marker on a
 * content-rich page means it was server-rendered (fine); a thin page with no
 * marker is just a short page (also fine). Neither is flagged.
 */
function assessRendering(frameworkSignals: string[], visibleText: string): RenderingHint {
  const wordCount = visibleText.split(/\s+/).filter(Boolean).length;
  const thin = wordCount < THIN_CONTENT_WORDS;
  const likelyClientRendered = frameworkSignals.length > 0 && thin;

  const signals = [...frameworkSignals];
  if (thin) signals.push(`thin visible content (${wordCount} words)`);

  return { likelyClientRendered, signals };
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
