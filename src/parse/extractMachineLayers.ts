import * as cheerio from "cheerio";
import type { HiddenBlock, HiddenBlockKind } from "../types.js";
import { isProse } from "../text/prose.js";
import { hasJapanese, spacedReadings, TEXT_BREAK } from "../text/readings.js";
import type { CssHidingRules, HidingRule } from "./cssHiding.js";

/**
 * Extraction of machine-facing layers that people do not see (ADR-0004).
 *
 * Heuristic by nature: inline styles, the `hidden` attribute and simple CSS
 * rules (see cssHiding.ts) count as "hidden"; there is no cascade. Text hidden
 * by anything more complex stays in the visible layer.
 */

/** The parts of a DOM element this module reads (avoids importing domhandler types). */
interface TaggedElement {
  tagName: string;
  attribs: Record<string, string>;
}

/**
 * Elements that break a line when rendered. cheerio's .text() concatenates
 * adjacent elements with no whitespace ("€290</p><p>In stock" → "€290In stock"),
 * which hides word boundaries from every text heuristic downstream.
 */
export const BLOCK_ELEMENTS =
  "p, div, li, dt, dd, h1, h2, h3, h4, h5, h6, td, th, tr, br, section, article, aside, header, footer, nav, main, summary, details, blockquote, figcaption, button, label, option";

/** The same elements for the scan text, where a <br> inside a phrase is a space, not a break. */
const BREAKING_TAGS = new Set(BLOCK_ELEMENTS.split(", ").filter((tag) => tag !== "br"));

/** Prefix of the marker attributes this module adds to the DOM. */
const MARKER_PREFIX = "data-semantic-integrity-";
/** Marks elements already collected so nested hidden elements are not double counted. */
const COLLECTED = `${MARKER_PREFIX}collected`;
/** Marks elements hidden by a CSS rule; the value is the kind, CSS_SOURCE the selector. */
const CSS_KIND = `${MARKER_PREFIX}css-kind`;
const CSS_SOURCE = `${MARKER_PREFIX}css-source`;

/**
 * Class names of interactive UI that scripts reveal (menus, dialogs, tabs).
 * Hiding them in CSS is ordinary UI, not cloaking.
 */
const INTERACTIVE_UI_CLASS = /(menu|dropdown|modal|popover|tooltip|collapse|drawer|offcanvas|accordion|tab-pane|dialog|toast|lightbox|carousel)/i;
/** Breakpoint-variant classes (Tailwind "md:block"): visible at some widths. */
const BREAKPOINT_VARIANT = /^(sm|md|lg|xl|2xl|min-|max-)[^:]*:/;

/** Comments shorter than this are build markers, not prose. */
const MIN_COMMENT_WORDS = 5;
/** data-* values shorter than this are configuration, not prose. */
const MIN_DATA_ATTRIBUTE_WORDS = 8;
/**
 * Hidden elements with at least this many words must read as prose to be
 * treated as text for people or models; otherwise they are data (coordinates,
 * serialized widget state) and marked non-prose. Shorter blocks ("€1,650",
 * "Out of stock") are always kept: they are the claims parity exists to check.
 */
const MIN_GATED_WORDS = 8;
/** Kinds the prose gate applies to: elements hidden by attribute, style or CSS. */
const GATED_KINDS: ReadonlySet<HiddenBlockKind> = new Set(["hidden", "offscreen", "css-hidden", "sr-only"]);

/** Custom element names that suggest text written for AI systems. */
const AI_TAG_NAME = /(^|[-_])(llm|llms|llmo|ai|gpt|genai|geo|aeo|machine|bot|agent|assistant)([-_]|$)/;

/** Non-executable script types that carry prose for machines. */
const PROSE_SCRIPT_TYPE = /plain|markdown|llm/;

/**
 * Navigation and shopping UI that storefronts ship hidden in the HTML (mega
 * menus, cart drawers, dialogs, variant pickers). An element counts as UI
 * chrome when it, or an ancestor, has one of these tags or roles, or a
 * class/id naming one of these parts. Matching is per "-"/"_" segment (or
 * two adjacent ones joined), so "site-header", "minicart-drawer" and
 * "quick-buy" match and "cartesian" does not.
 */
const CHROME_TAGS = new Set(["nav", "header", "footer", "dialog"]);
const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo", "dialog", "alertdialog", "menu", "menubar", "complementary"]);
const CHROME_SEGMENTS = new Set([
  "nav", "navigation", "navbar", "header", "footer", "dialog", "drawer", "sidebar", "menu", "megamenu",
  "cart", "minicart", "popup", "modal", "toast", "quickbuy", "quickview", "variant", "variants", "swatch", "swatches",
]);
/**
 * UI text is short or list-like. A hidden "chrome" block with this many
 * words of prose is an essay, not a menu, so it stays a counted machine
 * layer (hidden footer text is a classic cloaking spot).
 */
const MAX_CHROME_PROSE_WORDS = 80;
/** Kinds the UI-chrome test applies to; <template> blocks are always chrome. */
const CHROME_CANDIDATE_KINDS: ReadonlySet<HiddenBlockKind> = new Set(["hidden", "offscreen", "css-hidden", "aria-hidden"]);

/** Kinds removed from the visible layer. The others stay rendered. */
const REMOVED_KINDS: ReadonlySet<HiddenBlockKind> = new Set([
  "hidden",
  "offscreen",
  "css-hidden",
  "sr-only",
  "noscript",
  "template",
]);

const NO_CSS_RULES: CssHidingRules = { rules: [], responsiveShowClasses: new Set() };

export interface ExtractedBlocks {
  hiddenBlocks: HiddenBlock[];
  /** See ParsedPage.scanOnlyBlocks. */
  scanOnlyBlocks: HiddenBlock[];
}

/**
 * Collect non-visible text blocks and remove the non-rendered ones from the
 * DOM, so the caller's visible-text read excludes them. Mutates `$`.
 */
export function extractHiddenBlocks($: cheerio.CheerioAPI, cssRules: CssHidingRules = NO_CSS_RULES): ExtractedBlocks {
  const revealable = revealableIds($);
  markCssHidden($, cssRules);
  const elements = [
    ...collectStyledHidden($, revealable),
    ...collectNonRendered($, "noscript"),
    ...collectNonRendered($, "template"),
    ...collectAiTags($),
    ...collectProseScripts($),
  ];
  // After the elements: cheerio only exposes comments in a <template> once its HTML was read.
  const comments = gateProse(collectComments($), MIN_COMMENT_WORDS);
  const dataAttributes = gateProse(collectDataAttributes($), MIN_DATA_ATTRIBUTE_WORDS);
  const blocks: HiddenBlock[] = [...elements, ...comments.prose, ...dataAttributes.prose];
  $(`[${COLLECTED}]`).remove();
  return {
    hiddenBlocks: blocks.filter((block) => block.text.length > 0).map(markNonProse).map(limitUiChrome),
    scanOnlyBlocks: [...comments.scanOnly, ...dataAttributes.scanOnly],
  };
}

/**
 * Comments and data-* values are mostly build markers and configuration, so
 * only prose counts as a machine layer. The prose test reads plain English;
 * text it cannot judge as written is kept aside for the injection scan.
 */
function gateProse(blocks: HiddenBlock[], minWords: number): { prose: HiddenBlock[]; scanOnly: HiddenBlock[] } {
  const passes = (text: string) => wordCount(text) >= minWords && isProse(text);
  const prose = blocks.filter((block) => passes(block.text));
  const scanOnly = blocks.filter(
    ({ text }) => !passes(text) && (hasJapanese(text) || spacedReadings(text).some((reading) => passes(reading.text))),
  );
  return { prose, scanOnly };
}

/** Long prose is not UI chrome, wherever it sits. */
function limitUiChrome(block: HiddenBlock): HiddenBlock {
  if (!block.uiChrome || wordCount(block.text) < MAX_CHROME_PROSE_WORDS || !isProse(block.text)) return block;
  const { uiChrome: _dropped, ...rest } = block;
  return rest;
}

/** Large hidden blocks that are not prose are data; claims and the ratio skip them. */
function markNonProse(block: HiddenBlock): HiddenBlock {
  if (!GATED_KINDS.has(block.kind) || wordCount(block.text) < MIN_GATED_WORDS || isProse(block.text)) return block;
  return { ...block, nonProse: true };
}

/** Lowercased name/property → content for every <meta>; the first occurrence wins. */
export function extractMeta($: cheerio.CheerioAPI): Record<string, string> {
  const meta: Record<string, string> = {};
  $("meta[name], meta[property]").each((_, el) => {
    const key = ($(el).attr("property") ?? $(el).attr("name") ?? "").trim().toLowerCase();
    const content = $(el).attr("content")?.trim();
    if (key && content && !(key in meta)) meta[key] = content;
  });
  return meta;
}

/**
 * Ids of panels a visible control can open (tabs, accordions). Hiding those
 * is ordinary UI, not cloaking, so they stay in the visible layer.
 */
function revealableIds($: cheerio.CheerioAPI): Set<string> {
  const ids = new Set<string>();
  $("[aria-controls]").each((_, el) => {
    for (const id of ($(el).attr("aria-controls") ?? "").split(/\s+/)) if (id) ids.add(id);
  });
  $('a[href^="#"], [data-target^="#"], [data-bs-target^="#"]').each((_, el) => {
    const ref = $(el).attr("href") ?? $(el).attr("data-target") ?? $(el).attr("data-bs-target") ?? "";
    if (ref.length > 1) ids.add(ref.slice(1));
  });
  return ids;
}

/**
 * Mark elements matched by a hiding rule. Skips elements that are probably
 * visible after all: shown at a breakpoint, or interactive UI a script opens.
 */
function markCssHidden($: cheerio.CheerioAPI, cssRules: CssHidingRules): void {
  const present = presentClassesAndIds($);
  for (const rule of cssRules.rules) {
    const { className, id } = rule.selector;
    if ((className !== null && !present.has(`.${className}`)) || (id !== null && !present.has(`#${id}`))) continue;
    const selector = toCheerioSelector(rule);
    if (selector === null) continue;
    $(selector).each((_, el) => {
      if (!isTagged(el)) return;
      const classes = (el.attribs["class"] ?? "").split(/\s+/).filter(Boolean);
      const shownSomewhere = classes.some((c) => cssRules.responsiveShowClasses.has(c) || BREAKPOINT_VARIANT.test(c));
      const interactive = classes.some((c) => INTERACTIVE_UI_CLASS.test(c)) || /^(dialog|menu|tooltip|tabpanel)$/.test(el.attribs["role"] ?? "");
      if (shownSomewhere || interactive || el.attribs[CSS_KIND] !== undefined) return;
      $(el).attr(CSS_KIND, rule.kind).attr(CSS_SOURCE, rule.source);
    });
  }
}

/** Every ".class" and "#id" used in <body>, so rules for absent ones are skipped cheaply. */
function presentClassesAndIds($: cheerio.CheerioAPI): Set<string> {
  const present = new Set<string>();
  $("body [class], body [id]").each((_, el) => {
    for (const c of (el.attribs["class"] ?? "").split(/\s+/)) if (c) present.add(`.${c}`);
    if (el.attribs["id"]) present.add(`#${el.attribs["id"]}`);
  });
  return present;
}

/** Attribute selectors avoid CSS escaping; names with quotes or backslashes are skipped. */
function toCheerioSelector(rule: HidingRule): string | null {
  const { tag, className, id } = rule.selector;
  const name = className ?? id ?? "";
  if (/["\\]/.test(name)) return null;
  const attribute = className !== null ? `[class~="${name}"]` : `[id="${name}"]`;
  return `body ${tag ?? ""}${attribute}`;
}

function collectStyledHidden($: cheerio.CheerioAPI, revealable: Set<string>): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $(`body [style], body [hidden], body [aria-hidden], body [${CSS_KIND}]`).each((_, el) => {
    const node = $(el);
    if (node.closest(`[${COLLECTED}]`).length > 0) return;
    const kind = hiddenKind(el.attribs);
    if (kind === null) return;
    const isRevealable = node.attr("role") === "tabpanel" || revealable.has(node.attr("id") ?? "");
    if (isRevealable && kind !== "aria-hidden") return;
    if (REMOVED_KINDS.has(kind)) node.attr(COLLECTED, "");
    const cssSource = el.attribs[CSS_SOURCE];
    const where = cssSource && kind === el.attribs[CSS_KIND] ? `${describe(el)} [css ${cssSource}, heuristic]` : describe(el);
    const chrome = CHROME_CANDIDATE_KINDS.has(kind) && isUiChrome($, el);
    blocks.push({ kind, text: collapse(node.text()), scanText: scanTextOf(el), where, ...(chrome ? { uiChrome: true } : {}) });
  });
  return blocks;
}

function hiddenKind(attribs: Record<string, string>): HiddenBlockKind | null {
  const style = (attribs["style"] ?? "").toLowerCase().replace(/\s+/g, "");
  if (attribs["hidden"] !== undefined) return "hidden";
  if (/(^|;)(display:none|visibility:hidden)/.test(style)) return "hidden";
  if (/(^|;)(opacity:0(\.0+)?|font-size:0(px|em|rem|%)?)(;|$)/.test(style)) return "hidden";
  if (/(^|;)(max-)?height:0(px)?(;|$)/.test(style) && style.includes("overflow:hidden")) return "hidden";
  if (/(^|;)(left|top|right|text-indent|margin-left):-\d{3,}/.test(style)) return "offscreen";
  if (/(^|;)clip:rect\(0/.test(style) || /(^|;)clip-path:inset\(50%\)/.test(style)) return "offscreen";
  const cssKind = attribs[CSS_KIND];
  if (cssKind === "css-hidden" || cssKind === "sr-only") return cssKind;
  if (attribs["aria-hidden"] === "true") return "aria-hidden";
  return null;
}

function collectNonRendered($: cheerio.CheerioAPI, tag: "noscript" | "template"): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $(tag).each((_, el) => {
    // noscript/template contents may be raw markup; re-parse to get the text.
    const content = cheerio.load($(el).html() ?? "").root();
    const [root] = content.toArray();
    $(el).attr(COLLECTED, "");
    blocks.push({ kind: tag, text: collapse(content.text()), scanText: root ? scanTextOf(root) : "", where: describe(el), ...(tag === "template" ? { uiChrome: true } : {}) });
  });
  return blocks;
}

function collectAiTags($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("body *").each((_, el) => {
    if (!el.tagName.includes("-") || !AI_TAG_NAME.test(el.tagName)) return;
    if ($(el).closest(`[${COLLECTED}]`).length > 0) return;
    blocks.push({ kind: "custom-tag", text: collapse($(el).text()), scanText: scanTextOf(el), where: describe(el) });
  });
  return blocks;
}

function collectProseScripts($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("script[type]").each((_, el) => {
    const type = ($(el).attr("type") ?? "").toLowerCase();
    if (!PROSE_SCRIPT_TYPE.test(type)) return;
    blocks.push({ kind: "script-text", ...texts($(el).contents().text()), where: describe(el) });
  });
  return blocks;
}

function collectComments($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $.root()
    .find("*")
    .addBack()
    .contents()
    .each((_, node) => {
      if (node.type !== "comment" || !("data" in node)) return;
      const text = collapse(String(node.data));
      // Conditional comments (<!--[if IE]>) are markup, not prose.
      if (!text.startsWith("[if")) blocks.push({ kind: "comment", ...texts(text), where: "<!-- -->" });
    });
  return blocks;
}

function collectDataAttributes($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("html *").each((_, el) => {
    if (!isTagged(el)) return;
    const values = Object.entries(el.attribs).filter(([name]) => name.startsWith("data-") && !name.startsWith(MARKER_PREFIX));
    if (values.length === 0) return;
    // Described once: a hostile element can have a huge class list and many attributes.
    const element = describe(el);
    for (const [name, value] of values) {
      blocks.push({ kind: "data-attribute", ...texts(proseOf(value)), where: `${element}[${name}]` });
    }
  });
  return blocks;
}

/** JSON-valued attributes contribute their string leaves; anything else is used as is. */
function proseOf(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return stringLeaves(JSON.parse(trimmed)).map((leaf) => leaf.replaceAll(TEXT_BREAK, " ")).join(TEXT_BREAK);
  } catch {
    return value;
  }
}

/** Every string value inside a parsed JSON value, depth first. */
export function stringLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(stringLeaves);
  return [];
}

/** The element or an ancestor is navigation or shopping UI (heuristic). */
function isUiChrome($: cheerio.CheerioAPI, el: TaggedElement): boolean {
  const chain = [el, ...$(el as never).parents().toArray()];
  return chain.some((node) => {
    if (!isTagged(node)) return false;
    if (CHROME_TAGS.has(node.tagName) || CHROME_ROLES.has(node.attribs["role"] ?? "")) return true;
    const names = `${node.attribs["class"] ?? ""} ${node.attribs["id"] ?? ""}`.toLowerCase();
    return names.split(/\s+/).some(isChromeName);
  });
}

/** "minicart-drawer" → drawer; "quick-buy" → quickbuy: single segments and adjacent pairs. */
function isChromeName(name: string): boolean {
  const segments = name.split(/[_-]+/);
  return segments.some(
    (segment, index) => CHROME_SEGMENTS.has(segment) || CHROME_SEGMENTS.has(segment + (segments[index + 1] ?? "")),
  );
}

function isTagged(node: object): node is TaggedElement {
  return "tagName" in node && "attribs" in node;
}

/** Short locator such as `div#promo.sr` for the report. */
function describe(el: TaggedElement): string {
  const id = el.attribs["id"] ? `#${el.attribs["id"]}` : "";
  const firstClass = el.attribs["class"]?.trim().split(/\s+/)[0];
  return `${el.tagName}${id}${firstClass ? `.${firstClass}` : ""}`;
}

/** Collapse whitespace. JavaScript's \s includes U+FEFF, which is invisible, not a space, so it is kept. */
function collapse(value: string): string {
  return value.replace(/[^\S\uFEFF]+/g, " ").trim();
}

/** Collapsed text, and the same text with its breaks kept for the injection scan. */
function texts(raw: string): { text: string; scanText: string } {
  const scanText = collapseKeepingBreaks(raw);
  return { text: scanText.replaceAll(TEXT_BREAK, " "), scanText };
}

function collapseKeepingBreaks(raw: string): string {
  return raw.replace(/[^\S\uFEFF]+/g, (space) => (space.includes(TEXT_BREAK) ? TEXT_BREAK : " ")).trim();
}

/** The parts of a DOM node that scanTextOf reads. */
interface TextNode {
  type: string;
  tagName?: string;
  data?: string;
  children?: TextNode[];
}

/**
 * Text of a node with a TEXT_BREAK around every block element. Reads the DOM
 * without changing it, with an explicit stack: hostile pages nest deeply and
 * inserting nodes one by one is quadratic.
 */
function scanTextOf(node: object): string {
  const parts: string[] = [];
  const pending: (TextNode | string)[] = [node as TextNode];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (typeof next === "string") {
      parts.push(next);
    } else if (next.type === "text") {
      parts.push(next.data ?? "");
    } else if (next.tagName === "br") {
      parts.push(" ");
    } else if (next.type === "tag" || next.type === "root") {
      const edge = BREAKING_TAGS.has(next.tagName ?? "") ? TEXT_BREAK : "";
      parts.push(edge);
      pending.push(edge);
      for (const child of [...(next.children ?? [])].reverse()) pending.push(child);
    }
  }
  return collapseKeepingBreaks(parts.join(""));
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
