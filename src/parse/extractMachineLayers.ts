import * as cheerio from "cheerio";
import type { HiddenBlock, HiddenBlockKind, MetaTag, ScanOnlyBlock } from "../types.js";
import { isProse } from "../text/prose.js";
import { hasJapanese, spacedReadings, TEXT_BREAK } from "../text/readings.js";
import type { CssHidingRules, HidingRule } from "./cssHiding.js";
import {
  allElements,
  elementsInside,
  indexText,
  indexTextWithBreaks,
  isDeeperThan,
  nestingLimit,
  rawText,
  removeElements,
  selfOrAncestor,
  unwrapTemplate,
  type DomElement,
} from "./dom.js";

/**
 * Extraction of machine-facing layers that people do not see (ADR-0004).
 *
 * Heuristic by nature: inline styles, the `hidden` attribute and simple CSS
 * rules (see cssHiding.ts) count as "hidden"; there is no cascade. Text hidden
 * by anything more complex stays in the visible layer.
 */

/*
 * What this module knows about an element is kept in these collections, never
 * in the DOM: a page can write any attribute, so it could forge a marker there.
 */
/** Elements collected as a block that is not rendered; removed from the DOM at the end. */
type Collected = Set<DomElement>;
/** Elements hidden by a CSS rule, with the selector that hides them. */
type CssHidden = ReadonlyMap<DomElement, Pick<HidingRule, "kind" | "source">>;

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

/**
 * Serializing a <template> recurses inside parse5, so deeper contents are read
 * without the re-parse. Real templates nest a few dozen levels at most.
 */
const MAX_REPARSE_DEPTH = 500;

/**
 * Kinds that may nest are reported this many levels deep. Each block repeats
 * the text of the blocks inside it, so deeper ones add cost but no new text.
 */
const MAX_NESTED_BLOCKS = 20;

/** Text of a block: `text` for the report and claims, `scanText` for the injection scan. */
type Texts = Pick<HiddenBlock, "text" | "scanText">;
type TextOf = (el: DomElement) => Texts;

const NO_CSS_RULES: CssHidingRules = { rules: [], responsiveShowClasses: new Set() };

export interface ExtractedBlocks {
  hiddenBlocks: HiddenBlock[];
  /** See ParsedPage.scanOnlyBlocks. */
  scanOnlyBlocks: ScanOnlyBlock[];
}

/**
 * Collect non-visible text blocks and remove the non-rendered ones from the
 * DOM, so the caller's visible-text read excludes them. Mutates `$`.
 */
export function extractHiddenBlocks($: cheerio.CheerioAPI, cssRules: CssHidingRules = NO_CSS_RULES): ExtractedBlocks {
  const elements = allElements($);
  const inBody = elementsInside($, "body");
  // Read before templates are unwrapped: their contents are not in the page.
  const inHtml = elementsInside($, "html");
  const revealable = revealableIds(elements);
  const cssHidden = findCssHidden(inBody, cssRules);
  const collected: Collected = new Set();
  // Collecting does not change the page text, so one text index serves every step.
  const collapsed = indexText($);
  const withBreaks = indexTextWithBreaks($.root()[0]);
  const textOf: TextOf = (el) => withScanText(collapsed(el), withBreaks(el));
  const elementBlocks = [
    ...collectStyledHidden(inBody, revealable, cssHidden, collected, textOf),
    ...collectNonRendered($, elements, "noscript", collected, textOf),
    ...collectNonRendered($, elements, "template", collected, textOf),
    ...collectAiTags(inBody, collected, textOf),
    ...collectProseScripts(elements),
  ];
  const panels = collectUncontrolledPanels(inBody, controlledIds(elements, revealable), cssHidden, collected, textOf);
  // After templates are unwrapped, so that comments inside them are read.
  const comments = gateProse(collectComments($, elements), MIN_COMMENT_WORDS);
  const dataAttributes = gateProse(collectDataAttributes(inHtml), MIN_DATA_ATTRIBUTE_WORDS);
  const blocks: HiddenBlock[] = [...elementBlocks, ...comments.prose, ...dataAttributes.prose];
  removeElements(collected);
  return {
    hiddenBlocks: blocks.filter((block) => block.text.length > 0).map(markNonProse).map(limitUiChrome),
    scanOnlyBlocks: [...panels, ...comments.scanOnly, ...dataAttributes.scanOnly],
  };
}

/**
 * Comments and data-* values are mostly build markers and configuration, so
 * only prose counts as a machine layer. The prose test reads plain English;
 * text it cannot judge as written is kept aside for the injection scan.
 */
function gateProse(blocks: HiddenBlock[], minWords: number): { prose: HiddenBlock[]; scanOnly: ScanOnlyBlock[] } {
  const passes = (text: string) => wordCount(text) >= minWords && isProse(text);
  const prose: HiddenBlock[] = [];
  const scanOnly: ScanOnlyBlock[] = [];
  for (const block of blocks) {
    if (passes(block.text)) prose.push(block);
    else if (spacedReadings(block.text).some((reading) => passes(reading.text))) scanOnly.push(block);
    else if (hasJapanese(block.text)) scanOnly.push({ ...block, japaneseOnly: true });
  }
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

export interface ExtractedMeta {
  /** Lowercased name/property → content; the first occurrence wins. */
  meta: Record<string, string>;
  /** See ParsedPage.repeatedMeta. */
  repeatedMeta: MetaTag[];
}

/** Read every <meta> with a name or property. */
export function extractMeta($: cheerio.CheerioAPI): ExtractedMeta {
  // A Map, because a page can name a tag "constructor", which every plain object already has.
  const meta = new Map<string, string>();
  const repeatedMeta: MetaTag[] = [];
  const seen = new Set<string>();
  allElements($).filter("meta[name], meta[property]").each((_, el) => {
    const key = ($(el).attr("property") ?? $(el).attr("name") ?? "").trim().toLowerCase();
    const content = $(el).attr("content")?.trim();
    if (!key || !content) return;
    const tag = JSON.stringify([key, content]);
    if (seen.has(tag)) return;
    seen.add(tag);
    if (meta.has(key)) repeatedMeta.push({ key, content });
    else meta.set(key, content);
  });
  return { meta: Object.fromEntries(meta), repeatedMeta };
}

/**
 * Ids of panels a visible control can open (tabs, accordions). Hiding those
 * is ordinary UI, not cloaking, so they stay in the visible layer.
 */
function revealableIds(elements: cheerio.Cheerio<DomElement>): Set<string> {
  const ids = new Set<string>();
  elements.filter("[aria-controls]").each((_, el) => {
    for (const id of (el.attribs["aria-controls"] ?? "").split(/\s+/)) if (id) ids.add(id);
  });
  elements.filter('a[href^="#"], [data-target^="#"], [data-bs-target^="#"]').each((_, el) => {
    const ref = el.attribs["href"] ?? el.attribs["data-target"] ?? el.attribs["data-bs-target"] ?? "";
    if (ref.length > 1) ids.add(ref.slice(1));
  });
  return ids;
}

/**
 * Find elements matched by a hiding rule. Skips elements that are probably
 * visible after all: shown at a breakpoint, or interactive UI a script opens.
 */
function findCssHidden(inBody: DomElement[], cssRules: CssHidingRules): CssHidden {
  const cssHidden = new Map<DomElement, Pick<HidingRule, "kind" | "source">>();
  if (cssRules.rules.length === 0) return cssHidden;
  const bySelector = elementsBySelector(inBody);
  const staysVisible = new Map<DomElement, boolean>();
  for (const { selector, kind, source } of cssRules.rules) {
    const name = selector.className !== null ? `.${selector.className}` : `#${selector.id ?? ""}`;
    // Names with quotes or backslashes are skipped.
    if (/["\\]/.test(name)) continue;
    const key = `${selector.tag ?? ""}${name}`;
    for (const el of bySelector.get(key) ?? []) {
      let visible = staysVisible.get(el);
      if (visible === undefined) {
        visible = isShownSomewhere(el, cssRules.responsiveShowClasses);
        staysVisible.set(el, visible);
      }
      if (!visible && !cssHidden.has(el)) cssHidden.set(el, { kind, source });
    }
    // The first rule for a selector wins; later ones have nothing left to mark.
    bySelector.delete(key);
  }
  return cssHidden;
}

/** Shown at a breakpoint, or interactive UI a script opens. */
function isShownSomewhere(el: DomElement, responsiveShowClasses: Set<string>): boolean {
  return (
    /^(dialog|menu|tooltip)$/.test(el.attribs["role"] ?? "") ||
    classesOf(el).some((c) => responsiveShowClasses.has(c) || BREAKPOINT_VARIANT.test(c) || INTERACTIVE_UI_CLASS.test(c))
  );
}

/** Elements by each ".class", "#id", "tag.class" and "tag#id" that matches them. */
function elementsBySelector(inBody: DomElement[]): Map<string, DomElement[]> {
  const bySelector = new Map<string, DomElement[]>();
  for (const el of inBody) {
    const names = new Set(classesOf(el).map((c) => `.${c}`));
    if (el.attribs["id"]) names.add(`#${el.attribs["id"]}`);
    for (const name of names) {
      for (const key of [name, `${el.tagName}${name}`]) {
        const known = bySelector.get(key);
        if (known === undefined) bySelector.set(key, [el]);
        else known.push(el);
      }
    }
  }
  return bySelector;
}

function classesOf(el: DomElement): string[] {
  return (el.attribs["class"] ?? "").split(/\s+/).filter(Boolean);
}

function collectStyledHidden(
  inBody: DomElement[],
  revealable: Set<string>,
  cssHidden: CssHidden,
  collected: Collected,
  textOf: TextOf,
): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  const inUiChrome = selfOrAncestor(isUiChrome);
  const withinLimit = nestingLimit(MAX_NESTED_BLOCKS);
  // Document order: a parent is decided before its children.
  const insideCollected = new Set<unknown>();
  for (const el of inBody) {
    if (insideCollected.has(el.parent)) {
      insideCollected.add(el);
      continue;
    }
    // Tab panels are ordinary UI: a script shows the inactive ones. See collectUncontrolledPanels.
    const css = isTabPanel(el) ? undefined : cssHidden.get(el);
    const kind = hiddenKind(el.attribs, css?.kind);
    if (kind === null) continue;
    const isRevealable = isTabPanel(el) || revealable.has(el.attribs["id"] ?? "");
    if (isRevealable && kind !== "aria-hidden") continue;
    if (kind === "aria-hidden" && !withinLimit(el)) continue;
    const where = css !== undefined && kind === css.kind ? describeCssHidden(el, css.source) : describe(el);
    if (REMOVED_KINDS.has(kind)) {
      collected.add(el);
      insideCollected.add(el);
    }
    const chrome = CHROME_CANDIDATE_KINDS.has(kind) && inUiChrome(el);
    blocks.push({ kind, ...textOf(el), where, ...(chrome ? { uiChrome: true } : {}) });
  }
  return blocks;
}

/**
 * Hidden tab panels that no control on the page points to. Many sites wire
 * their tabs in script, so such a panel stays in the visible layer, but the
 * role alone does not show that people can open it: its text is scanned for
 * injection. Panels with a control, or a tab each, are not scanned, like
 * other visible text.
 */
function collectUncontrolledPanels(
  inBody: DomElement[],
  controlled: ReadonlySet<string>,
  cssHidden: CssHidden,
  collected: Collected,
  textOf: TextOf,
): ScanOnlyBlock[] {
  const blocks: ScanOnlyBlock[] = [];
  const isCollected = selfOrAncestor((el) => collected.has(el));
  const kindOf = (el: DomElement) => hiddenKind(el.attribs, undefined) ?? cssHidden.get(el)?.kind ?? null;
  const hasControl = (el: DomElement) =>
    controlled.has(el.attribs["id"] ?? "") && (isTabPanel(el) || kindOf(el) !== null);
  const isShownTab = (el: DomElement) =>
    el.attribs["role"] === "tab" && [null, "aria-hidden"].includes(kindOf(el)) && !isCollected(el) && textOf(el).text !== "";
  const withTab = panelsWithTab(inBody, isShownTab, (el) => kindOf(el) === null || hasControl(el));
  const canBeOpened = (el: DomElement) => hasControl(el) || withTab.has(el);
  // Code is not text, and what people can open inside the panel is content they can reach.
  const isLeftOut = (el: DomElement) => el.tagName === "script" || el.tagName === "style" || canBeOpened(el);
  // A panel's text includes the panels inside it, so only the outermost is read.
  const alreadyRead = new Set<unknown>();
  for (const el of inBody) {
    if (alreadyRead.has(el.parent) && !isLeftOut(el)) {
      alreadyRead.add(el);
      continue;
    }
    if (!isTabPanel(el) || canBeOpened(el) || isCollected(el)) continue;
    const kind = kindOf(el);
    // aria-hidden panels are blocks of their own already.
    if (kind === null || kind === "aria-hidden") continue;
    alreadyRead.add(el);
    const text = indexTextWithBreaks(el, isLeftOut)(el);
    const css = cssHidden.get(el);
    const where = css !== undefined && kind === css.kind ? describeCssHidden(el, css.source) : describe(el);
    blocks.push({ kind, ...withScanText(collapse(text), text), where, repeatsNested: true });
  }
  return blocks;
}

/**
 * Tab panels of widgets wired in script (Docusaurus, for example, writes no ids
 * or aria-controls): there is a shown tab for every panel. Tabs and panels are
 * counted per enclosing panel, so that a tab inside a panel nobody can open
 * does not vouch for anything.
 */
function panelsWithTab(
  inBody: DomElement[],
  isShownTab: (el: DomElement) => boolean,
  isOpenable: (panel: DomElement) => boolean,
): Set<DomElement> {
  interface Scope {
    /** The enclosing panel; undefined for the page itself. */
    panel?: DomElement;
    tabs: number;
    panels: number;
  }
  const page: Scope = { tabs: 0, panels: 0 };
  /** The scope that an element's children are in. */
  const scopes = new Map<unknown, Scope>();
  const outerScopes = new Map<DomElement, Scope>();
  for (const el of inBody) {
    const scope = scopes.get(el.parent) ?? page;
    scopes.set(el, scope);
    if (isTabPanel(el)) {
      scope.panels += 1;
      outerScopes.set(el, scope);
      scopes.set(el, { panel: el, tabs: 0, panels: 0 });
    } else if (isShownTab(el)) scope.tabs += 1;
  }
  const withTab = new Set<DomElement>();
  const reachable = new Set<DomElement>();
  // Document order: an outer panel is decided before the ones inside it.
  for (const [panel, scope] of outerScopes) {
    if (scope.panel !== undefined && !reachable.has(scope.panel)) continue;
    if (scope.tabs >= scope.panels) withTab.add(panel);
    if (withTab.has(panel) || isOpenable(panel)) reachable.add(panel);
  }
  return withTab;
}

/**
 * Ids that some control points to, read more generously than revealableIds:
 * every target attribute counts, and so does the fragment of a full URL. It
 * only spares tab panels the scan, so it does not change the visible layer.
 */
function controlledIds(elements: cheerio.Cheerio<DomElement>, revealable: ReadonlySet<string>): Set<string> {
  const ids = new Set(revealable);
  elements.filter("a[href], [data-target], [data-bs-target]").each((_, el) => {
    for (const name of ["href", "data-target", "data-bs-target"]) {
      const target = el.attribs[name] ?? "";
      const hash = target.indexOf("#");
      if (hash === -1 || hash === target.length - 1) continue;
      const fragment = target.slice(hash + 1);
      ids.add(fragment);
      ids.add(decodeFragment(fragment));
    }
  });
  return ids;
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

function isTabPanel(el: DomElement): boolean {
  return el.attribs["role"] === "tabpanel";
}

function hiddenKind(attribs: Record<string, string>, cssKind: HidingRule["kind"] | undefined): HiddenBlockKind | null {
  const style = (attribs["style"] ?? "").toLowerCase().replace(/\s+/g, "");
  if (attribs["hidden"] !== undefined) return "hidden";
  if (/(^|;)(display:none|visibility:hidden)/.test(style)) return "hidden";
  if (/(^|;)(opacity:0(\.0+)?|font-size:0(px|em|rem|%)?)(;|$)/.test(style)) return "hidden";
  if (/(^|;)(max-)?height:0(px)?(;|$)/.test(style) && style.includes("overflow:hidden")) return "hidden";
  if (/(^|;)(left|top|right|text-indent|margin-left):-\d{3,}/.test(style)) return "offscreen";
  if (/(^|;)clip:rect\(0/.test(style) || /(^|;)clip-path:inset\(50%\)/.test(style)) return "offscreen";
  if (cssKind !== undefined) return cssKind;
  if (attribs["aria-hidden"] === "true") return "aria-hidden";
  return null;
}

function collectNonRendered(
  $: cheerio.CheerioAPI,
  elements: cheerio.Cheerio<DomElement>,
  tag: "noscript" | "template",
  collected: Collected,
  textOf: TextOf,
): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  const withinLimit = nestingLimit(MAX_NESTED_BLOCKS);
  elements.filter(tag).each((_, el) => {
    if (tag === "template") unwrapTemplate(el);
    if (!withinLimit(el)) return;
    // noscript/template contents may be raw markup; re-parse to get the text.
    const texts = isDeeperThan(el, MAX_REPARSE_DEPTH) ? textOf(el) : markupTexts($(el).html() ?? "");
    collected.add(el);
    blocks.push({ kind: tag, ...texts, where: describe(el), ...(tag === "template" ? { uiChrome: true } : {}) });
  });
  return blocks;
}

function markupTexts(html: string): Texts {
  const root = cheerio.load(html).root()[0];
  return withScanText(root === undefined ? "" : collapse(rawText(root)), indexTextWithBreaks(root)(root));
}

function collectAiTags(inBody: DomElement[], collected: Collected, textOf: TextOf): HiddenBlock[] {
  const isCollected = selfOrAncestor((el) => collected.has(el));
  const withinLimit = nestingLimit(MAX_NESTED_BLOCKS);
  return inBody
    .filter((el) => el.tagName.includes("-") && AI_TAG_NAME.test(el.tagName) && !isCollected(el) && withinLimit(el))
    .map((el) => ({ kind: "custom-tag", ...textOf(el), where: describe(el) }));
}

function collectProseScripts(elements: cheerio.Cheerio<DomElement>): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  elements.filter("script[type]").each((_, el) => {
    if (!PROSE_SCRIPT_TYPE.test((el.attribs["type"] ?? "").toLowerCase())) return;
    blocks.push({ kind: "script-text", ...withScanText(collapse(rawText(el)), rawText(el)), where: describe(el) });
  });
  return blocks;
}

function collectComments($: cheerio.CheerioAPI, elements: cheerio.Cheerio<DomElement>): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  for (const parent of [...$.root().toArray(), ...elements.toArray()]) {
    for (const node of parent.children) {
      if (node.type !== "comment") continue;
      const text = collapse(node.data);
      // Conditional comments (<!--[if IE]>) are markup, not prose.
      if (!text.startsWith("[if")) blocks.push({ kind: "comment", ...withScanText(text, node.data), where: "<!-- -->" });
    }
  }
  return blocks;
}

function collectDataAttributes(elements: DomElement[]): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  for (const el of elements) {
    const values = Object.entries(el.attribs).filter(([name]) => name.startsWith("data-"));
    if (values.length === 0) continue;
    // Described once: a hostile element can have a huge class list and many attributes.
    const element = describe(el);
    for (const [name, value] of values) {
      const strings = proseOf(value);
      blocks.push({ kind: "data-attribute", ...withScanText(collapse(strings), strings), where: `${element}[${name}]` });
    }
  }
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
  const leaves: string[] = [];
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === "string") leaves.push(current);
    if (typeof current !== "object" || current === null) continue;
    const children: unknown[] = Array.isArray(current) ? current : Object.values(current);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }
  return leaves;
}

/** The element itself is navigation or shopping UI (heuristic). */
function isUiChrome(el: DomElement): boolean {
  if (CHROME_TAGS.has(el.tagName) || CHROME_ROLES.has(el.attribs["role"] ?? "")) return true;
  const names = `${el.attribs["class"] ?? ""} ${el.attribs["id"] ?? ""}`.toLowerCase();
  return names.split(/\s+/).some(isChromeName);
}

/** "minicart-drawer" → drawer; "quick-buy" → quickbuy: single segments and adjacent pairs. */
function isChromeName(name: string): boolean {
  const segments = name.split(/[_-]+/);
  return segments.some(
    (segment, index) => CHROME_SEGMENTS.has(segment) || CHROME_SEGMENTS.has(segment + (segments[index + 1] ?? "")),
  );
}

/** Short locator such as `div#promo.sr` for the report. */
function describe(el: DomElement): string {
  const id = el.attribs["id"] ? `#${el.attribs["id"]}` : "";
  const firstClass = el.attribs["class"]?.trim().split(/\s+/)[0];
  return `${el.tagName}${id}${firstClass ? `.${firstClass}` : ""}`;
}

function describeCssHidden(el: DomElement, source: string): string {
  return `${describe(el)} [css ${source}, heuristic]`;
}

/** Add the scan text only where it says more than `text`: breaks, or a U+FEFF inside a word. */
function withScanText(text: string, rawWithBreaks: string): Texts {
  const scanText = collapseForScan(rawWithBreaks);
  return scanText === text ? { text } : { text, scanText };
}

/** Collapse whitespace, keeping breaks. JavaScript's \s includes U+FEFF, which is invisible, not a space. */
function collapseForScan(value: string): string {
  return value.replace(/[^\S\uFEFF]+/g, (space) => (space.includes(TEXT_BREAK) ? TEXT_BREAK : " ")).trim();
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
