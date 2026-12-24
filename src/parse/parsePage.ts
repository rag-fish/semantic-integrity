import type * as cheerio from "cheerio";
import type { Heading, ParsedPage, RenderingHint, WebMcpSignals } from "../types.js";
import { canApply, type StyleSheet } from "./cssCascade.js";
import { parseCssHidingRules } from "./cssHiding.js";
import { addSpaceAfter, allElements, BLOCK_ELEMENTS, elementsInside, indexText, rawText, removeElements, type DomElement } from "./dom.js";
import { extractHiddenBlocks, extractMeta } from "./extractMachineLayers.js";
import { loadHtml } from "./loadHtml.js";
import { extractReferencePriceTexts } from "./referencePrices.js";
import { collectPageText, withoutBreaks } from "./unseenText.js";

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
  /** Is the sheet a <link> names among them? By default, all are or none is. */
  isRead?: (href: string) => boolean;
}

export function parsePage(html: string, options: ParseOptions = {}): ParsedPage {
  const $ = loadHtml(withoutBreaks(html));
  const elements = allElements($);

  const title = textOrNull(elements.filter("head > title").first().text());
  const metaDescription = attrOrNull(elements.filter('meta[name="description"]').attr("content"));
  const canonicalUrl = attrOrNull(elements.filter('link[rel="canonical"]').attr("href"));
  const robots = attrOrNull(elements.filter('meta[name="robots"]').attr("content"));

  const textOf = indexText($);
  const headings = extractHeadings(elements, textOf);
  const jsonLd = extractJsonLd($, elements);

  // Collect client-rendering signals from the full DOM BEFORE scripts/noscript
  // are stripped below — that is where the framework fingerprints live.
  const frameworkSignals = collectFrameworkSignals($, elements, textOf);
  const webMcp = collectWebMcpSignals($, elements);

  const linked = options.stylesheets ?? [];
  // Reads the page as it was sent, so it comes before every change below.
  const { unseen, shown } = collectPageText($, [...appliedStyles($), ...linked.map((css) => ({ css, media: "", isLinked: true }))], hasUnreadSheet($, options.isRead ?? (() => linked.length > 0)));

  addSpaceAfter($, elements.filter(BLOCK_ELEMENTS));
  const meta = extractMeta($);
  // Collects machine-facing blocks and removes the hidden ones from the DOM,
  // so the visible text below is what a person actually sees.
  const hiddenBlocks = extractHiddenBlocks($, parseCssHidingRules([...elements.filter("style").toArray().map(rawText), ...linked]));

  removeElements(allElements($).filter("script, style, noscript, template"));
  const visibleElements = allElements($);
  const visibleText = indexText($)(visibleElements.filter("body")[0]);
  const referencePriceTexts = extractReferencePriceTexts($);

  const faqVisible = detectVisibleFaq(visibleElements, headings);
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
    unseenTexts: unseen,
    shownText: shown,
    meta,
    jsonLd,
    faqVisible,
    renderingHint,
    webMcp,
  };
}

/** Does a linked sheet that the tool did not read apply to the page? */
function hasUnreadSheet($: cheerio.CheerioAPI, isRead: (href: string) => boolean): boolean {
  return appliedSheets($).some((el) => {
    const href = (el.attribs["href"] ?? "").trim();
    return el.tagName === "link" && href !== "" && el.attribs["disabled"] === undefined && !FONTS_ONLY.test(href) && canApply(el.attribs["media"] ?? "") && !isRead(href);
  });
}
/** These hosts serve nothing but fonts. */
const FONTS_ONLY = /^(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.bunny\.net|use\.typekit\.net)\//i;

/** The <style> and <link> elements a browser applies: not in a <template>, of type CSS, and not of an alternate style set. */
function appliedSheets($: cheerio.CheerioAPI): DomElement[] {
  // The first title names the set in use.
  const sheets = elementsInside($, "html").filter((el) => el.tagName === "style" || (el.tagName === "link" && /(?:^|\s)stylesheet(?:\s|$)/i.test(el.attribs["rel"] ?? "")));
  const isAlternate = (el: DomElement) => /(?:^|\s)alternate(?:\s|$)/i.test(el.attribs["rel"] ?? "");
  const preferred = sheets.find((el) => el.attribs["title"] && !isAlternate(el))?.attribs["title"];
  return sheets.filter((el) => /^\s*(?:|text\/css)\s*(?:;.*)?$/i.test(el.attribs["type"] ?? "") && (!el.attribs["title"] ? true : el.attribs["title"] === preferred && !isAlternate(el)));
}

function appliedStyles($: cheerio.CheerioAPI): StyleSheet[] {
  return appliedSheets($).filter((el) => el.tagName === "style").map((el) => ({ css: rawText(el), media: el.attribs["media"] ?? "" }));
}

/**
 * Static WebMCP signals. Must run before scripts are removed. Attribute names
 * come from the WebMCP spec (iframe allow="tools") and its declarative-API
 * explainer (form toolname); see docs/standards-landscape.md.
 */
function collectWebMcpSignals($: cheerio.CheerioAPI, elements: cheerio.Cheerio<DomElement>): WebMcpSignals {
  const declarativeToolForms = elements
    .filter("form[toolname]")
    .toArray()
    .map((el) => el.attribs["toolname"] ?? "")
    .filter(Boolean);
  const toolsIframes = elements
    .filter("iframe[allow]")
    .filter((_, el) => /(^|;)\s*tools(\s|;|$)/.test(el.attribs["allow"] ?? "")).length;
  const imperativeRegistrationText = elements
    .filter("script:not([src])")
    .toArray()
    .some((el) => /modelContext\s*\.\s*registerTool\s*\(/.test($(el).contents().text()));
  return { declarativeToolForms, toolsIframes, imperativeRegistrationText };
}

/**
 * Look for fingerprints of client-side rendering frameworks and empty mount
 * nodes. Must run before scripts/noscript are removed from the DOM.
 */
function collectFrameworkSignals(
  $: cheerio.CheerioAPI,
  elements: cheerio.Cheerio<DomElement>,
  textOf: (el: DomElement) => string,
): string[] {
  const signals: string[] = [];

  if (elements.filter("script#__NEXT_DATA__").length > 0) signals.push("Next.js __NEXT_DATA__ payload");
  if (elements.filter("[ng-version]").length > 0) signals.push("Angular ng-version attribute");

  const inlineScripts = elements
    .filter("script:not([src])")
    .toArray()
    .map((el) => $(el).contents().text())
    .join("\n");
  if (/window\.__NUXT__/.test(inlineScripts)) signals.push("Nuxt __NUXT__ payload");
  if (/window\.__remixContext/.test(inlineScripts)) signals.push("Remix context payload");

  // A common SPA shell: a mount node that is present but empty pre-hydration.
  for (const selector of ["#root", "#app", "[data-reactroot]"]) {
    const node = elements.filter(selector)[0];
    if (node !== undefined && textOf(node).length === 0) {
      signals.push(`empty mount node "${selector}"`);
      break;
    }
  }

  const noscript = elements.filter("noscript").toArray().map(rawText).join("").toLowerCase();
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

function extractHeadings(elements: cheerio.Cheerio<DomElement>, textOf: (el: DomElement) => string): Heading[] {
  const headings: Heading[] = [];
  elements.filter("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const level = Number(el.tagName.slice(1));
    const text = textOf(el);
    if (text) headings.push({ level, text });
  });
  return headings;
}

/** Parse every <script type="application/ld+json"> block, skipping invalid JSON. */
function extractJsonLd($: cheerio.CheerioAPI, elements: cheerio.Cheerio<DomElement>): unknown[] {
  const blocks: unknown[] = [];
  elements.filter('script[type="application/ld+json"]').each((_, el) => {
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
function detectVisibleFaq(elements: cheerio.Cheerio<DomElement>, headings: Heading[]): boolean {
  if (elements.filter("details > summary").length >= 2) return true;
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
