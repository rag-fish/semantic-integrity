import * as cheerio from "cheerio";
import { TEXT_BREAK } from "../text/readings.js";
import type { UnseenText } from "../types.js";
import { resolveStyles, type StyleSheet } from "./cssCascade.js";
import { BREAKING_TAGS, elementsInside, indexTextWithBreaks, isElement, isParent, rawText, type DomElement, type DomNode } from "./dom.js";
import { AI_TAG_NAME, describe, hiddenKind } from "./extractMachineLayers.js";
import { judgeStyles, type HiddenByStyle } from "./hiddenStyle.js";
import { findOpenable } from "./openable.js";
import { isTabPanel } from "./tabPanels.js";

/**
 * Everything in the HTML that people are not shown, for the injection scan
 * (ADR-0007). A string is collected unless it is shown or is one of the
 * exceptions in that ADR; do not add an exception here without adding it there.
 *
 * Reads the page as parsed, before anything is removed from it, and changes
 * nothing. It feeds no layer, claim or ratio.
 */

export interface PageText {
  unseen: UnseenText[];
  /** What people are shown or can open, with a TEXT_BREAK between blocks. */
  shown: string;
}

/** Elements whose content browsers do not draw as text. */
const NEVER_DRAWN = new Set([
  "head", "template", "noscript", "script", "style", "title", "desc", "metadata", "defs", "symbol", "datalist", "video", "audio", "canvas", "object",
  "iframe", "noembed", "noframes", "rp", "annotation", "annotation-xml",
]);
/** Their content is markup that the parser kept as one string. */
const RAW_MARKUP = new Set(["noscript", "iframe", "noembed", "noframes"]);
/** Script types that run, configure the browser, or are run by a loader ("a1b2-text/javascript", "text/babel"). */
const EXECUTABLE_TYPE = /^(?:|module|importmap|speculationrules|(?:[\w-]+-)?(?:text|application)\/(?:x-)?(?:java|ecma|j|live)script(?:1\.\d)?|text\/(?:babel|jsx|typescript|partytown))$/;
/** Exception 1: attributes that hold code. */
const CODE_ATTRIBUTE = /^(?:style|on.+)$/;
/** Exception 2: fields that show their value; checkboxes, options and buttons do not. */
const SHOWS_VALUE = /^(?:|text|search|url|tel|email|number|date|time|month|week|datetime-local|button|submit|reset)$/;
/** No pattern matches less than this ("[INST]"). */
const MIN_LENGTH = 6;
/** Pages inside pages (srcdoc, noscript): deeper ones are read as plain text. */
const MAX_PAGE_DEPTH = 3;

export function collectPageText($: cheerio.CheerioAPI, sheets: readonly StyleSheet[]): PageText {
  const root = $.root()[0];
  if (root === undefined) return { unseen: [], shown: "" };
  const collector = new Collector();
  const shownElements = collector.readText(root, $, sheets);
  collector.readMarkup(root, shownElements, 0);
  return { unseen: collector.unseen, shown: collector.shown.join("") };
}

/** Text that is read as one piece, and the label it is reported under. */
type Unit = { el: DomElement; label: string } & (
  | { type: "whole" }
  /** A hidden tab panel: panels inside it that people can open are shown. */
  | { type: "panel" }
  /** Text hidden by its color or visibility, which elements inside it can undo. */
  | { type: "text" }
);

class Collector {
  readonly unseen: UnseenText[] = [];
  readonly shown: string[] = [];
  private readonly seen = new Set<string>();

  private add(where: string | (() => string), text: string): void {
    if (text.length < MIN_LENGTH || this.seen.has(text)) return;
    this.seen.add(text);
    this.unseen.push({ where: typeof where === "string" ? where : where(), text });
  }

  /** Sort the text of the page into shown and unseen. Returns the elements that are shown. */
  readText(root: DomNode, $: cheerio.CheerioAPI, sheets: readonly StyleSheet[]): Set<DomElement> {
    // <html> itself is not "inside" it.
    const elements = htmlAnd(elementsInside($, "html"), root);
    const { hidden, textHidden } = judgeStyles(elements, resolveStyles($, elements, sheets));
    const hiding = new Map<DomElement, HiddenByStyle>();
    for (const el of elements) {
      // The reading that layers use comes first, so that nothing they treat as hidden is missed.
      const kind = hiddenKind(el.attribs, undefined);
      const isClosed = (el.tagName === "dialog" && el.attribs["open"] === undefined) || el.attribs["popover"] !== undefined;
      if (kind === "hidden" || kind === "offscreen") hiding.set(el, { kind, selector: null });
      else if (hidden.has(el)) hiding.set(el, hidden.get(el) as HiddenByStyle);
      else if (isClosed) hiding.set(el, { kind: "hidden", selector: null });
    }
    const openable = findOpenable({
      elements,
      isHidden: (el) => hiding.has(el),
      isReadAloud: (el) => /^(?:sr-only|offscreen)$/.test(hiding.get(el)?.kind ?? ""),
      isNeverDrawn: (el) => NEVER_DRAWN.has(el.tagName),
    });

    const unitOf = (el: DomElement): Unit | null => {
      if (NEVER_DRAWN.has(el.tagName)) return { el, type: "whole", label: `${labelOfUndrawn(el)} ${describe(el)}` };
      const how = hiding.get(el);
      const isAriaHidden = el.attribs["aria-hidden"] === "true";
      const bySheet = how !== undefined && how.selector !== null;
      // A panel hidden by CSS and aria-hidden is read as an aria-hidden block (ADR-0004 addendum H).
      if (how !== undefined && !(bySheet && isAriaHidden && isTabPanel(el))) {
        if (openable.has(el)) return null;
        return { el, type: isTabPanel(el) ? "panel" : "whole", label: labelOfHidden(el, how) };
      }
      if (isAriaHidden) return { el, type: "whole", label: `aria-hidden ${describe(el)}` };
      if (el.tagName.includes("-") && AI_TAG_NAME.test(el.tagName)) return { el, type: "whole", label: `custom-tag ${describe(el)}` };
      const text = textHidden.get(el);
      return text === undefined ? null : { el, type: "text", label: labelOfHidden(el, text) };
    };

    const shownElements = new Set<DomElement>();
    let isTitleRead = false;
    const stack: (DomNode | string)[] = [root];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (typeof node === "string") {
        this.shown.push(node);
      } else if (!isParent(node)) {
        if (node.type === "text") this.shown.push(node.data);
      } else if (isElement(node) && node.tagName === "head") {
        // Nothing in it is drawn, but the first <title> is shown in the tab.
        pushChildren(stack, node);
      } else if (isElement(node) && node.tagName === "title" && !isTitleRead && node.parent !== null && isElement(node.parent as DomNode) && (node.parent as DomElement).tagName === "head") {
        isTitleRead = true;
        this.shown.push(TEXT_BREAK, rawText(node), TEXT_BREAK);
      } else {
        const unit = isElement(node) ? unitOf(node) : null;
        if (unit === null) {
          const edge = !isElement(node) ? "" : node.tagName === "br" ? " " : BREAKING_TAGS.has(node.tagName) ? TEXT_BREAK : "";
          if (isElement(node)) shownElements.add(node);
          this.shown.push(edge);
          stack.push(edge);
          pushChildren(stack, node);
        } else if (!isMarkupRead(unit.el)) {
          for (const inner of this.readUnit(unit, hiding, openable, textHidden).reverse()) stack.push(inner);
        }
      }
    }
    return shownElements;
  }

  /** Add the text of an unseen element. Returns the elements inside it that are shown after all. */
  private readUnit(
    { el, type, label }: Unit,
    hiding: ReadonlyMap<DomElement, unknown>,
    openable: ReadonlySet<DomElement>,
    textHidden: ReadonlyMap<DomElement, unknown>,
  ): DomElement[] {
    const shownInside: DomElement[] = [];
    const isShown = (inner: DomElement) =>
      inner !== el && ((type === "panel" && isTabPanel(inner) && openable.has(inner)) || (type === "text" && !textHidden.has(inner) && !hiding.has(inner)));
    const whole = textOf(el, (inner) => {
      const shown = isShown(inner);
      if (shown) shownInside.push(inner);
      return shown || isCode(inner);
    });
    this.add(label, whole);
    // A hidden element can also stand in the middle of a phrase.
    const isLeftOut = (inner: DomElement) =>
      inner !== el && (hiding.has(inner) || !["aria-hidden", null].includes(hiddenKind(inner.attribs, undefined)) || isShown(inner) || isCode(inner));
    this.add(label, textOf(el, isLeftOut));
    return shownInside;
  }

  /** Attributes, comments, doctypes and data scripts, wherever they are, and pages inside the page. */
  readMarkup(root: DomNode, shownElements: ReadonlySet<DomElement>, pageDepth: number): void {
    const stack: DomNode[] = [root];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (node.type === "comment") this.add("comment <!-- -->", collapse(node.data));
      else if (node.type === "directive") this.add("doctype", node.data);
      else if (isParent(node)) {
        if (isElement(node)) this.readElement(node, shownElements, pageDepth);
        for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index] as DomNode);
      }
    }
  }

  private readElement(el: DomElement, shownElements: ReadonlySet<DomElement>, pageDepth: number): void {
    // Described once: a hostile element can have a huge class list and many attributes.
    let description: string | undefined;
    const element = () => (description ??= describe(el));
    if (el.tagName === "script" && isDataScript(el)) {
      const isJsonLd = (el.attribs["type"] ?? "").trim().toLowerCase() === "application/ld+json";
      this.addData(() => (isJsonLd ? "json-ld" : `script-text ${element()}`), rawText(el));
    } else if (RAW_MARKUP.has(el.tagName)) {
      this.readPage(() => `${labelOfUndrawn(el)} ${element()}`, rawText(el), pageDepth);
    }
    for (const [name, value] of Object.entries(el.attribs)) {
      if (value.length < MIN_LENGTH || CODE_ATTRIBUTE.test(name)) continue;
      if (shownElements.has(el) && isShownValue(el, name)) {
        this.shown.push(TEXT_BREAK, value, TEXT_BREAK);
        continue;
      }
      const where = () => labelOfAttribute(el, name, element());
      if (name === "srcdoc") this.readPage(where, value, pageDepth);
      else this.addData(where, value);
    }
  }

  /** JSON is read string by string, keys included, so that separate strings do not form a sentence. */
  private addData(where: () => string, value: string): void {
    const strings = jsonStrings(value);
    if (strings === null) this.add(where, collapse(value));
    else for (const text of strings) this.add(where, collapse(text));
  }

  /**
   * A page in an attribute or raw element: nothing in it counts as shown.
   * All parsing of page HTML outside parsePage happens here.
   */
  private readPage(where: () => string, html: string, pageDepth: number): void {
    const text = withoutBreaks(html);
    if (text.trim().length < MIN_LENGTH) return;
    const root = pageDepth < MAX_PAGE_DEPTH && /[<&]/.test(text) ? cheerio.load(text).root()[0] : undefined;
    if (root === undefined) {
      this.add(where, collapse(text));
      return;
    }
    this.add(where, textOf(root, isCode));
    this.add(where, textOf(root, (el) => isCode(el) || !["aria-hidden", null].includes(hiddenKind(el.attribs, undefined))));
    this.readMarkup(root, new Set(), pageDepth + 1);
  }
}

function htmlAnd(elements: DomElement[], root: DomNode): DomElement[] {
  const html = isParent(root) ? root.children.find((node) => isElement(node) && node.tagName === "html") : undefined;
  return html === undefined ? elements : [html as DomElement, ...elements];
}

function isCode(el: DomElement): boolean {
  // Data scripts are read on their own, and so is markup kept as a string.
  return el.tagName === "script" || el.tagName === "style" || RAW_MARKUP.has(el.tagName);
}

function isMarkupRead(el: DomElement): boolean {
  return isCode(el);
}

function isDataScript(el: DomElement): boolean {
  const { type, language } = el.attribs;
  return !EXECUTABLE_TYPE.test((type ?? (language ? `text/${language}` : "")).trim().toLowerCase());
}

function isShownValue(el: DomElement, name: string): boolean {
  if (el.tagName === "textarea") return name === "placeholder" && rawText(el) === "";
  if (el.tagName !== "input" || !SHOWS_VALUE.test((el.attribs["type"] ?? "").trim().toLowerCase())) return false;
  // A placeholder behind a value is not shown.
  return name === "value" || (name === "placeholder" && !el.attribs["value"]);
}

function labelOfHidden(el: DomElement, { kind, selector }: HiddenByStyle): string {
  return `${kind} ${describe(el)}${selector === null ? "" : ` [css ${selector}, heuristic]`}`;
}

function labelOfUndrawn(el: DomElement): string {
  return el.tagName === "template" || el.tagName === "noscript" ? el.tagName : "hidden";
}

/** Meta tags and data-* keep the labels their layers have. */
function labelOfAttribute(el: DomElement, name: string, element: string): string {
  if (name.startsWith("data-")) return `data-attribute ${element}[${name}]`;
  const key = (el.attribs["property"] ?? el.attribs["name"] ?? "").trim().toLowerCase();
  if (el.tagName === "meta" && name === "content" && key !== "") return `meta ${key}`;
  return `attribute ${element}[${name}]`;
}

/**
 * The strings of a JSON object or array, keys included; null when the value is
 * not one. Read from the source, because parsing drops repeated keys.
 */
function jsonStrings(value: string): string[] | null {
  if (!/^\s*[{["]/.test(value)) return null;
  try {
    JSON.parse(value);
  } catch {
    return null;
  }
  const strings: string[] = [];
  for (let start = value.indexOf('"'); start !== -1; ) {
    let end = start + 1;
    while (value[end] !== '"') end += value[end] === "\\" ? 2 : 1;
    if (end - start > MIN_LENGTH) strings.push(JSON.parse(value.slice(start, end + 1)) as string);
    start = value.indexOf('"', end + 1);
  }
  return strings;
}

function textOf(root: DomNode, isLeftOut: (el: DomElement) => boolean): string {
  return collapse(indexTextWithBreaks(root, isLeftOut)(root), true);
}

/**
 * Collapse whitespace. JavaScript's \s includes U+FEFF, which is invisible, not
 * a space: it stays inside a word.
 */
function collapse(value: string, keepBreaks = false): string {
  return value
    .replace(/\s+/g, (space) => (keepBreaks && space.includes(TEXT_BREAK) ? TEXT_BREAK : /^\uFEFF+$/.test(space) ? "\uFEFF" : " "))
    .trim();
}

/** A page must not be able to write the parser's own marker. */
export function withoutBreaks(html: string): string {
  return html.replace(/\u2029|&#(?:0*8233(?!\d)|x0*2029(?![\da-f]));?/gi, " ");
}

function pushChildren(stack: (DomNode | string)[], node: DomNode): void {
  if (!isParent(node)) return;
  for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index] as DomNode);
}
