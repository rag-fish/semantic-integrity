import * as cheerio from "cheerio";
import type { HiddenBlock, HiddenBlockKind } from "../types.js";

/**
 * Extraction of machine-facing layers that people do not see (ADR-0004).
 *
 * Heuristic by nature: stylesheets are not evaluated, so only inline styles
 * and the `hidden` attribute count as "hidden". Text hidden by CSS classes
 * stays in the visible layer.
 */

/** The parts of a DOM element this module reads (avoids importing domhandler types). */
interface TaggedElement {
  tagName: string;
  attribs: Record<string, string>;
}

/** Marks elements already collected so nested hidden elements are not double counted. */
const COLLECTED = "data-semantic-integrity-collected";

/** Comments shorter than this are build markers, not prose. */
const MIN_COMMENT_WORDS = 5;
/** data-* values shorter than this are configuration, not prose. */
const MIN_DATA_ATTRIBUTE_WORDS = 8;
/**
 * Share of tokens that must be plain words for text to count as prose.
 * Keeps CSS class lists ("p-4 md:flex items-center"), ids and commented-out
 * markup out of the machine layers.
 */
const MIN_PROSE_SHARE = 0.6;
const PLAIN_WORD = /^["'(]?[A-Za-z][a-z']*[.,;:!?)"']*$/;

/** Custom element names that suggest text written for AI systems. */
const AI_TAG_NAME = /(^|[-_])(llm|llms|llmo|ai|gpt|genai|geo|aeo|machine|bot|agent|assistant)([-_]|$)/;

/** Non-executable script types that carry prose for machines. */
const PROSE_SCRIPT_TYPE = /plain|markdown|llm/;

/** Kinds removed from the visible layer. The others stay rendered. */
const REMOVED_KINDS: ReadonlySet<HiddenBlockKind> = new Set(["hidden", "offscreen", "noscript", "template"]);

/**
 * Collect non-visible text blocks and remove the non-rendered ones from the
 * DOM, so the caller's visible-text read excludes them. Mutates `$`.
 */
export function extractHiddenBlocks($: cheerio.CheerioAPI): HiddenBlock[] {
  const revealable = revealableIds($);
  const blocks: HiddenBlock[] = [
    ...collectStyledHidden($, revealable),
    ...collectNonRendered($, "noscript"),
    ...collectNonRendered($, "template"),
    ...collectAiTags($),
    ...collectProseScripts($),
    ...collectComments($),
    ...collectDataAttributes($),
  ];
  $(`[${COLLECTED}]`).remove();
  return blocks.filter((block) => block.text.length > 0);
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

function collectStyledHidden($: cheerio.CheerioAPI, revealable: Set<string>): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("body [style], body [hidden], body [aria-hidden]").each((_, el) => {
    const node = $(el);
    if (node.closest(`[${COLLECTED}]`).length > 0) return;
    const kind = hiddenKind(el.attribs);
    if (kind === null) return;
    const isRevealable = node.attr("role") === "tabpanel" || revealable.has(node.attr("id") ?? "");
    if (isRevealable && kind !== "aria-hidden") return;
    if (REMOVED_KINDS.has(kind)) node.attr(COLLECTED, "");
    blocks.push({ kind, text: collapse(node.text()), where: describe(el) });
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
  if (attribs["aria-hidden"] === "true") return "aria-hidden";
  return null;
}

function collectNonRendered($: cheerio.CheerioAPI, tag: "noscript" | "template"): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $(tag).each((_, el) => {
    // noscript/template contents may be raw markup; re-parse to get the text.
    const text = collapse(cheerio.load($(el).html() ?? "").text());
    $(el).attr(COLLECTED, "");
    blocks.push({ kind: tag, text, where: describe(el) });
  });
  return blocks;
}

function collectAiTags($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("body *").each((_, el) => {
    if (!el.tagName.includes("-") || !AI_TAG_NAME.test(el.tagName)) return;
    if ($(el).closest(`[${COLLECTED}]`).length > 0) return;
    blocks.push({ kind: "custom-tag", text: collapse($(el).text()), where: describe(el) });
  });
  return blocks;
}

function collectProseScripts($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("script[type]").each((_, el) => {
    const type = ($(el).attr("type") ?? "").toLowerCase();
    if (!PROSE_SCRIPT_TYPE.test(type)) return;
    blocks.push({ kind: "script-text", text: collapse($(el).contents().text()), where: describe(el) });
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
      if (!text.startsWith("[if") && wordCount(text) >= MIN_COMMENT_WORDS && looksLikeProse(text)) {
        blocks.push({ kind: "comment", text, where: "<!-- -->" });
      }
    });
  return blocks;
}

function collectDataAttributes($: cheerio.CheerioAPI): HiddenBlock[] {
  const blocks: HiddenBlock[] = [];
  $("html *").each((_, el) => {
    if (!isTagged(el)) return;
    for (const [name, value] of Object.entries(el.attribs)) {
      if (!name.startsWith("data-") || name === COLLECTED) continue;
      const text = collapse(proseOf(value));
      if (wordCount(text) >= MIN_DATA_ATTRIBUTE_WORDS && looksLikeProse(text)) {
        blocks.push({ kind: "data-attribute", text, where: `${describe(el)}[${name}]` });
      }
    }
  });
  return blocks;
}

/** JSON-valued attributes contribute their string leaves; anything else is used as is. */
function proseOf(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return stringLeaves(JSON.parse(trimmed)).join(" ");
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

/** Heuristic: most tokens are ordinary words, not identifiers or markup. */
function looksLikeProse(text: string): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  const plain = tokens.filter((token) => PLAIN_WORD.test(token)).length;
  return tokens.length > 0 && plain / tokens.length >= MIN_PROSE_SHARE;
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

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
