import type * as cheerio from "cheerio";
import { decodeEntities, ENTITY, TAG, TEXT_BREAK } from "../text/readings.js";
import type { Markup, UnseenText } from "../types.js";
import { resolveStyles, type StyleSheet } from "./cssCascade.js";
import { BREAKING_TAGS, elementsInside, indexTextWithBreaks, isElement, isParent, rawText, type DomElement, type DomNode } from "./dom.js";
import { AI_TAG_NAME, describe, hiddenKind } from "./extractMachineLayers.js";
import { judgeStyles, type HiddenByStyle } from "./hiddenStyle.js";
import { loadHtml, newCopyBudget } from "./loadHtml.js";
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
  "head", "template", "noscript", "script", "style", "title", "desc", "metadata", "defs", "symbol", "mask", "clipPath", "marker", "pattern", "datalist", "progress", "meter", "video", "audio", "canvas", "object",
  "iframe", "noembed", "noframes", "rp", "annotation", "annotation-xml",
]);
/** Their content is markup that the parser kept as one string. */
const RAW_MARKUP = new Set(["noscript", "iframe", "noembed", "noframes"]);
/** Script types that run, configure the browser, or are run by a loader ("a1b2-text/javascript", "text/babel", those of page speed plugins). */
const EXECUTABLE_TYPE = /^(?:|module|importmap|speculationrules|(?:[\w-]+-)?(?:text|application)\/(?:x-)?(?:java|ecma|j|live)script(?:1\.\d)?|text\/(?:babel|jsx|typescript|partytown|psajs|rocketscript)|(?:litespeed|nitropack)\/(?:java|inline)script|rocketlazyloadscript|pmdelayedscript)$/;
/** Marks of cookie banners on a "text/plain" script that they run once people agree. */
const CONSENT_ATTRIBUTE = /^data-(?:cookie-?consent|cookie-?category|category|usercentrics)$/;
const CONSENT_CLASS = /(?:^|\s)(?:optanon-category-|_iub_cs_activate|cmplz-)/;
/** Exception 1: attributes that hold code. */
const CODE_ATTRIBUTE = new RegExp(
  "^(?:style|on(?:abort|(?:after|before)print|auxclick|before(?:input|matches?|toggle|unload)|blur|cancel|canplay(?:through)?|change|click|close|command|" +
    "contextmenu|context(?:lost|restored)|copy|cuechange|cut|dblclick|drag(?:end|enter|leave|over|start)?|drop|durationchange|emptied|ended|error|focus(?:in|out)?|" +
    "formdata|(?:got|lost)pointercapture|hashchange|input|invalid|key(?:down|press|up)|languagechange|load(?:ed(?:meta)?data|end|start)?|message(?:error)?|" +
    "mouse(?:down|enter|leave|move|out|over|up|wheel)|offline|online|page(?:hide|reveal|show|swap)|paste|pause|play(?:ing)?|" +
    "pointer(?:cancel|down|enter|leave|move|out|over|rawupdate|up)|popstate|progress|ratechange|rejectionhandled|reset|resize|scroll(?:end)?|" +
    "securitypolicyviolation|seek(?:ed|ing)|select(?:ionchange|start)?|slotchange|stalled|storage|submit|suspend|timeupdate|toggle|" +
    "touch(?:cancel|end|move|start)|transition(?:cancel|end|run|start)|animation(?:cancel|end|iteration|start)|unhandledrejection|unload|volumechange|waiting|wheel))$",
);
/** Exception 2: fields that show their value and placeholder as text. */
const TEXT_FIELD = /^(?:|text|search|url|tel|email)$/;
const LABELLED_BY_VALUE = /^(?:button|submit|reset)$/;
/** Fields that show only numbers and dates; browsers drop any other value. */
const NUMBER_FIELD = /^(?:number|date|time|month|week|datetime-local)$/;
/** Elements that only format the text around them. */
const FORMATTING = /^(?:a|abbr|b|bdi|br|cite|code|del|em|font|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|time|u|var)$/i;
/** Stands in no page text: it is taken out first. */
const EDGE = "\uFFFF";
/** No pattern matches less than this ("[INST]"). */
const MIN_LENGTH = 6;
export interface PageTextOptions {
  /** A linked sheet was not read, so the page may have a background nobody declared. */
  hasUnreadSheet?: boolean;
  /**
   * What the layers take for hidden is scanned even where the cascade shows it:
   * a page can hold CSS that this tool applies and browsers drop.
   */
  hiddenForLayers?: ReadonlyMap<DomElement, HiddenByStyle>;
}

/** Pages inside pages (srcdoc, noscript): deeper ones are read as plain text. */
const MAX_PAGE_DEPTH = 3;
const MAX_JSON_DEPTH = 3;

export function collectPageText($: cheerio.CheerioAPI, sheets: readonly StyleSheet[], options: PageTextOptions = {}): PageText {
  const root = $.root()[0];
  if (root === undefined) return { unseen: [], shown: "" };
  const collector = new Collector();
  const shownElements = collector.readText(root, $, sheets, options);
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
  /** SVG draws only the text in <text> and <foreignObject>. */
  | { type: "svg" }
);

/** Hidden text up to the next element that is shown. */
interface Piece {
  label: string;
  text: string;
  /** Without the text of <noscript> and the like. */
  bareText: string;
}

class Collector {
  readonly unseen: UnseenText[] = [];
  readonly shown: string[] = [];
  private readonly seen = new Set<string>();
  private hiddenForLayers: ReadonlyMap<DomElement, unknown> = new Map();
  private readonly parsed = new Map<string, DomNode>();
  private placeholderHidden: ReadonlySet<DomElement> = new Set();

  /** For all pages inside this one together. The layers parse <noscript> again, with the budget of the page. */
  private readonly copyBudget = newCopyBudget();

  private add(where: string | (() => string), text: string, markup?: Markup, source?: UnseenText["source"], isPart = false): void {
    // Texts of elements, strings and JSON are judged differently.
    const key = `${source ?? ""} ${text}`;
    if (text.length < MIN_LENGTH || this.seen.has(key)) return;
    this.seen.add(key);
    this.unseen.push({ where: cut(typeof where === "string" ? where : where(), MAX_LABEL), text, ...(markup === undefined ? {} : { markup }), ...(source === undefined ? {} : { source }), ...(isPart ? { isPart } : {}) });
  }

  /** A string as written, and as the HTML it may be: without tags, which can stand in the middle of a phrase, and entities. */
  private addString(where: string | (() => string), written: string, isInJson = false): void {
    // In JSON, a paragraph of Markdown is a passage of its own, and so is the line that opens or closes a block of code. The marks between them are as long as the spaces in the text.
    const marked = (isInJson ? written.replace(/^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:```|~~~).*$/gm, "\n$&\n").split(/\n\s*\n/) : [written]).map((paragraph) => collapse(paragraph)).filter(Boolean).join(TEXT_BREAK);
    const text = marked.replaceAll(TEXT_BREAK, " ");
    const source = isInJson ? "json" : "string";
    const asWritten: Markup = { breaks: [], tags: [], isHtml: true };
    const plain: Markup = { breaks: [], tags: [], isHtml: false };
    const parts: string[] = [];
    let [copied, length, endsInSpace] = [0, 0, true];
    const append = (part: string) => {
      const collapsed = part.replace(/\s+/g, " ").slice(endsInSpace && /^\s/.test(part) ? 1 : 0);
      if (collapsed === "") return;
      parts.push(collapsed);
      length += collapsed.length;
      endsInSpace = /\s$/.test(collapsed);
    };
    const appendUpTo = (end: number) => {
      for (const [index, paragraph] of marked.slice(copied, end).split(TEXT_BREAK).entries()) {
        if (index > 0) {
          asWritten.breaks.push(copied);
          plain.breaks.push(length);
          append(" ");
          copied += 1;
        }
        append(decodeEntities(paragraph));
        copied += paragraph.length;
      }
    };
    for (const { 0: tag, 1: name = "", index } of text.matchAll(TAG)) {
      const isBreaking = BREAKING_TAGS.has(name.toLowerCase());
      appendUpTo(index);
      if (isBreaking) {
        asWritten.breaks.push(index);
        plain.breaks.push(length);
      }
      if (isBreaking || name.toLowerCase() === "br") append(" ");
      copied = index + tag.length;
      const isBare = /^<\/?[a-z\d]+ ?\/?>$/i.test(tag) && (isBreaking || FORMATTING.test(name));
      if (!isBare) asWritten.tags.push({ start: index, end: copied });
    }
    if (copied === 0 && marked === text && !ENTITY.test(text)) return this.add(where, text, undefined, source);
    appendUpTo(text.length);
    this.add(where, text, asWritten, source);
    this.add(where, parts.join(""), plain, source);
  }

  /** Neighbouring texts, of which only what runs over from one to the next is new. */
  private addJoined(where: string, texts: string[], isPart = false): void {
    const seams: number[] = [];
    let text = "";
    for (const written of texts) {
      const whole = collapseInside(written);
      // A match over a seam is near it, and the middle was read already.
      const part = whole.length <= 2 * MAX_OVERLAP ? whole : `${whole.slice(0, MAX_OVERLAP)}${GAP}${whole.slice(-MAX_OVERLAP)}`;
      text += part;
      seams.push(text.length);
    }
    this.unseen.push({ where: cut(where, MAX_LABEL), text, seams, ...(isPart ? { isPart } : {}) });
  }

  /** Sort the text of the page into shown and unseen. Returns the elements that are shown. */
  readText(root: DomNode, $: cheerio.CheerioAPI, sheets: readonly StyleSheet[], { hasUnreadSheet = false, hiddenForLayers = new Map() }: PageTextOptions): Set<DomElement> {
    this.hiddenForLayers = hiddenForLayers;
    // <html> itself is not "inside" it.
    const elements = htmlAnd(elementsInside($, "html"), root);
    const styles = resolveStyles($, elements, sheets);
    this.placeholderHidden = styles.placeholderHidden;
    const isBackgroundKnown = !hasUnreadSheet && !styles.hasImport;
    const { hidden, invisible, ...closed } = judgeStyles(elements, styles, { isBackgroundKnown });
    const hiding = new Map<DomElement, HiddenByStyle>();
    for (const el of elements) {
      // The reading that layers use comes first, so that nothing they treat as hidden is missed.
      const kind = hiddenKind(el.attribs, undefined);
      const isClosed = (el.tagName === "dialog" && el.attribs["open"] === undefined) || el.attribs["popover"] !== undefined;
      if (kind === "hidden" || kind === "offscreen") hiding.set(el, { kind, selector: null });
      else if (hidden.has(el)) hiding.set(el, hidden.get(el) as HiddenByStyle);
      else if (isClosed) hiding.set(el, { kind: "hidden", selector: null });
      else if (hiddenForLayers.has(el)) hiding.set(el, hiddenForLayers.get(el) as HiddenByStyle);
    }
    // Nobody can open a <details> without its <summary>.
    for (const el of elements) {
      if (el.tagName !== "details" || el.attribs["open"] !== undefined || hiding.has(el)) continue;
      const summary = el.children.find((child) => isElement(child) && child.tagName === "summary") as DomElement | undefined;
      if (summary !== undefined && (hiding.has(summary) || invisible.has(summary))) hiding.set(el, { kind: "hidden", selector: null });
    }
    const openable = findOpenable({
      elements,
      isHidden: (el) => hiding.has(el) || invisible.has(el),
      isReadAloud: (el) => /^(?:sr-only|offscreen)$/.test(hiding.get(el)?.kind ?? ""),
      isNeverDrawn: (el) => NEVER_DRAWN.has(el.tagName),
    });

    // What is inside an open element is not hidden with it.
    const { textHidden } = openable.size > 0 ? judgeStyles(elements, styles, { opened: openable, isBackgroundKnown }) : closed;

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
      if (el.tagName === "svg") return { el, type: "svg", label: `hidden ${describe(el)}` };
      const text = textHidden.get(el);
      return text === undefined ? null : { el, type: "text", label: labelOfHidden(el, text) };
    };

    const shownElements = new Set<DomElement>();
    let isTitleRead = false;
    /** Hidden elements with nothing shown between them: whoever extracts the text reads them as one. */
    let run: Piece[] = [];
    let runEnd = 0;
    const endRun = () => {
      const [first, ...others] = run;
      if (first !== undefined && others.length > 0) {
        const readings = [run.map(({ text }) => text)];
        if (run.some(({ text, bareText }) => text !== bareText)) readings.push(run.map(({ bareText }) => bareText));
        for (const texts of readings) {
          this.addJoined(first.label, texts);
          this.addJoined(first.label, texts.map((text) => `${text} `));
        }
      }
      run = [];
    };
    const addToRun = (piece: Piece) => {
      if (this.shown.slice(runEnd).some((text) => text.trim() !== "" || text === TEXT_BREAK)) endRun();
      run.push(piece);
      runEnd = this.shown.length;
    };
    const stack: (DomNode | string | Piece)[] = [root];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (typeof node === "string") {
        this.shown.push(node);
      } else if ("label" in node) {
        addToRun(node);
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
          const edge = isElement(node) ? edgeOf(node) : "";
          if (isElement(node)) shownElements.add(node);
          this.shown.push(edge);
          stack.push(edge);
          pushChildren(stack, node);
        } else if (!isMarkupRead(unit.el)) {
          const shownInside = this.readUnit(unit, hiding, openable, textHidden);
          // What an <svg> does not draw is hidden element by element.
          const pieces = unit.type === "svg" ? shownInside : piecesOf(unit, new Set(shownInside), (html) => this.textInMarkup(html));
          for (const piece of pieces.reverse()) stack.push(piece);
        }
      }
    }
    endRun();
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
    /** Hidden for a reason of their own; nothing inside them is shown after all. */
    const closed = new Set<unknown>();
    /** Elements that are unseen even without the one around them. */
    const unseenInside = new Set<DomElement>();
    const isShown = (inner: DomElement): boolean => {
      if (inner === el) return false;
      if (type === "panel") return isTabPanel(inner) && openable.has(inner);
      // What is drawn, and what is hidden for a reason of its own, is read on its own.
      if (type === "svg") return /^(?:text|foreignObject)$/.test(inner.tagName) || NEVER_DRAWN.has(inner.tagName) || hiding.has(inner);
      // The page title is shown in the tab, whatever the style of <html>.
      if (type === "text" && inner.tagName === "head") return true;
      return type === "text" && !closed.has(inner) && !textHidden.has(inner);
    };
    const whole = textOf(el, (inner) => {
      // Parents are asked about before their children.
      if (closed.has(parentElement(inner)) || (inner !== el && (hiding.has(inner) || isUnseenByItself(inner)))) closed.add(inner);
      const shown = isShown(inner);
      if (shown) shownInside.push(inner);
      else if (inner !== el && !isCode(inner) && (hiding.has(inner) || isUnseenByItself(inner))) unseenInside.add(inner);
      return shown || isCode(inner);
    });
    this.add(label, whole);
    // A hidden element can also stand in the middle of a phrase.
    const isLeftOut = (inner: DomElement) =>
      inner !== el && (hiding.has(inner) || !["aria-hidden", null].includes(hiddenKind(inner.attribs, undefined)) || isShown(inner) || isCode(inner));
    this.add(label, textOf(el, isLeftOut));
    // This element and each unseen one inside it by themselves, so that neither the text around it nor hidden text in it splits a phrase.
    // Every text is in one of these readings at most, which keeps them linear.
    const shown = new Set(shownInside);
    for (const root of unseenInside.size === 0 ? [] : [el, ...unseenInside]) {
      this.add(label, textOf(root, (inner) => inner !== root && (unseenInside.has(inner) || shown.has(inner) || isCode(inner))), undefined, undefined, true);
    }
    // With everything, without what the layers take for hidden, and without all that is.
    const isOutOfLayers = (inner: DomElement) => inner !== el && (isHiddenByItself(inner) || this.hiddenForLayers.has(inner));
    const isOutOfDrawing = (inner: DomElement) => inner !== el && (isOutOfText(inner) || hiding.has(inner) || (NEVER_DRAWN.has(inner.tagName) && !isRawMarkup(inner)));
    this.addReading(label, el, (inner) => shown.has(inner));
    this.addReading(label, el, (inner) => shown.has(inner) || isOutOfLayers(inner));
    this.addReading(label, el, (inner) => shown.has(inner) || (inner !== el && isOutOfText(inner)));
    this.addReading(label, el, (inner) => shown.has(inner) || isOutOfDrawing(inner));
    return shownInside;
  }

  /** Attributes, comments, doctypes and data scripts, wherever they are, and pages inside the page. */
  readMarkup(root: DomNode, shownElements: ReadonlySet<DomElement>, pageDepth: number): void {
    const stack: DomNode[] = [root];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      if (node.type === "comment") this.addString("comment <!-- -->", node.data);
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
    } else if (isRawMarkup(el)) {
      this.readPage(() => `${labelOfUndrawn(el)} ${element()}`, rawText(el), pageDepth);
    }
    for (const [name, value] of Object.entries(el.attribs)) {
      if (value.length < MIN_LENGTH || CODE_ATTRIBUTE.test(name)) continue;
      if (shownElements.has(el) && isShownValue(el, name) && !(name === "placeholder" && this.placeholderHidden.has(el))) {
        this.shown.push(TEXT_BREAK, value, TEXT_BREAK);
        continue;
      }
      const where = () => labelOfAttribute(el, name, element());
      if (name === "srcdoc") this.readPage(where, value, pageDepth);
      else this.addData(where, value);
    }
  }

  /** JSON is read string by string, keys included, so that separate strings do not form a sentence. A string can hold JSON again. */
  private addData(where: () => string, value: string, depth = 0): void {
    const strings = depth < MAX_JSON_DEPTH ? jsonStrings(value) : null;
    if (strings === null) this.addString(where, value, depth > 0);
    else for (const text of strings) this.addData(where, text, depth + 1);
  }

  /** Parsed once: hidden elements are read with what is in it, too. */
  private parseMarkup(html: string): DomNode | undefined {
    // The parser drops all text after a <frameset>, but whoever reads the source finds it.
    const root = this.parsed.get(html) ?? loadHtml(/<frameset/i.test(html) ? html.replace(/<(\/?)frameset/gi, "<$1x-frameset").replace(/<frame(?=[\s/>])/gi, "<embed") : html, this.copyBudget).root()[0];
    if (root !== undefined) this.parsed.set(html, root);
    return root;
  }

  /**
   * An element without what `isLeftOut` takes. What the parser kept as one
   * string (raw markup, data scripts) is read on its own; here a phrase counts
   * that runs over its edge.
   */
  private addReading(where: string, root: DomNode, isLeftOut: (el: DomElement) => boolean): void {
    this.add(where, textOf(root, (el) => isLeftOut(el) || isCode(el)), undefined, undefined, true);
    const all = this.textWithKept(root, isLeftOut);
    const withoutData = this.textWithKept(root, (el) => isLeftOut(el) || el.tagName === "script");
    for (const text of new Set([all, withoutData])) {
      const pieces = text.split(EDGE);
      if (pieces.length === 1) continue;
      this.addJoined(where, pieces, true);
      this.addJoined(where, pieces.map((piece) => `${piece} `), true);
    }
  }

  /** As written, with an EDGE on both sides of every string that the parser kept. */
  private textWithKept(root: DomNode, isLeftOut: (el: DomElement) => boolean, depth = 0): string {
    const read = (data: string, parent: unknown) => {
      const text = data.replaceAll(EDGE, "");
      if (parent === null || !isElement(parent as DomNode) || !isKept(parent as DomElement)) return text;
      if (!isRawMarkup(parent)) return `${EDGE}${textInData(text)}${EDGE}`;
      const html = withoutBreaks(text);
      const page = depth < MAX_PAGE_DEPTH && /[<&]/.test(html) ? this.parseMarkup(html) : undefined;
      return `${EDGE}${page === undefined ? text : this.textWithKept(page, isLeftOut, depth + 1)}${EDGE}`;
    };
    return indexTextWithBreaks(root, (el) => isLeftOut(el) || (isCode(el) && !isKept(el)), read)(root);
  }

  /** Raw markup as a passage of its own. */
  private textInMarkup(html: string): string {
    const page = /[<&]/.test(html) ? this.parseMarkup(withoutBreaks(html)) : undefined;
    return `${TEXT_BREAK}${page === undefined ? html : this.textWithKept(page, (el) => isOutOfText(el) || el.tagName === "script").replaceAll(EDGE, "")}${TEXT_BREAK}`;
  }

  /**
   * A page in an attribute or raw element: nothing in it counts as shown.
   * All parsing of page HTML outside parsePage happens here.
   */
  private readPage(where: () => string, html: string, pageDepth: number): void {
    const text = withoutBreaks(html);
    if (text.trim().length < MIN_LENGTH) return;
    const root = pageDepth < MAX_PAGE_DEPTH && /[<&]/.test(text) ? this.parseMarkup(text) : undefined;
    if (root === undefined) {
      this.add(where, collapse(text), undefined, "string");
      return;
    }
    this.add(where, textOf(root, isCode));
    this.add(where, textOf(root, (el) => isCode(el) || !["aria-hidden", null].includes(hiddenKind(el.attribs, undefined))));
    const unseenInside = new Set(elementsBelow(root).filter((el) => !isCode(el) && isUnseenByItself(el)));
    for (const node of unseenInside.size === 0 ? [] : [root, ...unseenInside]) {
      this.add(where, textOf(node, (inner) => inner !== node && (unseenInside.has(inner) || isCode(inner))), undefined, undefined, true);
    }
    this.addReading(where(), root, () => false);
    this.addReading(where(), root, isOutOfText);
    this.readMarkup(root, new Set(), pageDepth + 1);
  }
}

function htmlAnd(elements: DomElement[], root: DomNode): DomElement[] {
  const html = isParent(root) ? root.children.find((node) => isElement(node) && node.tagName === "html") : undefined;
  return html === undefined ? elements : [html as DomElement, ...elements];
}

/** The text of an unseen element, and in their places the elements inside it that are shown after all. */
function piecesOf({ el, label }: Unit, shownInside: ReadonlySet<DomElement>, textInMarkup: (html: string) => string): (DomElement | Piece)[] {
  const pieces: (DomElement | Piece)[] = [];
  let texts: string[] = [];
  let bareTexts: string[] = [];
  const add = (text: string) => {
    texts.push(text);
    bareTexts.push(text);
  };
  const endPiece = () => {
    if (texts.length > 0) pieces.push({ label, text: texts.join(""), bareText: bareTexts.join("") });
    [texts, bareTexts] = [[], []];
  };
  const stack: (DomNode | string)[] = [el];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (typeof node === "string") add(node);
    else if (node.type === "text") add(node.data);
    else if (isElement(node) && shownInside.has(node)) {
      endPiece();
      pieces.push(node);
    } else if (isElement(node)) {
      const edge = edgeOf(node);
      if (edge !== "") add(edge);
      if (edge !== "") stack.push(edge);
      if (isRawMarkup(node)) texts.push(textInMarkup(rawText(node)));
      else if (!isCode(node)) pushChildren(stack, node);
    } else {
      // The contents of a <template>.
      pushChildren(stack, node);
    }
  }
  endPiece();
  return pieces;
}

/** <noscript> and the like, whose content the parser kept as one string. In an <svg> it is read as elements. */
function isRawMarkup(node: unknown): boolean {
  return node !== null && isElement(node as DomNode) && RAW_MARKUP.has((node as DomElement).tagName) && !(node as DomElement).namespace?.endsWith("/svg") && !(node as DomElement).namespace?.endsWith("/MathML");
}

/** Hidden for a reason of its own: it can stand in the middle of a phrase. */
function isOutOfText(el: DomElement): boolean {
  return el.tagName === "template" || isHiddenByItself(el);
}

/** The text of a data script: no phrase runs from one JSON string to the next. */
function textInData(data: string): string {
  return jsonStrings(data)?.join(GAP) ?? decodeEntities(data.replace(TAG, ""));
}

/** The parser kept its content as one string that is not code. */
function isKept(el: DomElement): boolean {
  return isRawMarkup(el) || (el.tagName === "script" && isDataScript(el));
}

function isHiddenByItself(el: DomElement): boolean {
  return !["aria-hidden", null].includes(hiddenKind(el.attribs, undefined));
}

/** Unseen for its name or attributes, whatever is around it. */
function isUnseenByItself(el: DomElement): boolean {
  return hiddenKind(el.attribs, undefined) !== null || NEVER_DRAWN.has(el.tagName) || (el.tagName.includes("-") && AI_TAG_NAME.test(el.tagName));
}

function elementsBelow(root: DomNode): DomElement[] {
  const elements: DomElement[] = [];
  const stack: DomNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (isElement(node)) elements.push(node);
    pushChildren(stack, node);
  }
  return elements;
}

/** The parser puts a fragment between a <template> and its contents. */
function parentElement(el: DomElement): unknown {
  const { parent } = el;
  return parent === null || isElement(parent as DomNode) ? parent : parent.parent;
}

/** What an element puts around its text: a block breaks the line. */
function edgeOf(el: DomElement): string {
  return el.tagName === "br" ? " " : BREAKING_TAGS.has(el.tagName) ? TEXT_BREAK : "";
}

function isCode(el: DomElement): boolean {
  // Data scripts are read on their own, and so is markup kept as a string.
  return el.tagName === "script" || el.tagName === "style" || isRawMarkup(el);
}

function isMarkupRead(el: DomElement): boolean {
  return isCode(el);
}

function isDataScript(el: DomElement): boolean {
  const { type, language } = el.attribs;
  const written = (type ?? (language ? `text/${language}` : "")).trim().toLowerCase();
  if (written === "text/plain" && (CONSENT_CLASS.test(el.attribs["class"] ?? "") || Object.keys(el.attribs).some((name) => CONSENT_ATTRIBUTE.test(name)))) return false;
  return !EXECUTABLE_TYPE.test(written);
}

function isShownValue(el: DomElement, name: string): boolean {
  if (el.tagName === "textarea") return name === "placeholder" && rawText(el) === "";
  if (el.tagName !== "input") return false;
  const type = (el.attribs["type"] ?? "").toLowerCase();
  const isKnown = TEXT_FIELD.test(type) || NUMBER_FIELD.test(type) || LABELLED_BY_VALUE.test(type) || /^(?:hidden|checkbox|radio|range|color|file|image|password)$/.test(type);
  // Browsers read an unknown type as text. A placeholder behind a value is not shown.
  if (!isKnown || TEXT_FIELD.test(type)) return name === "value" || (name === "placeholder" && !el.attribs["value"]);
  if (name === "placeholder") return type === "number" && !el.attribs["value"];
  return name === "value" && (LABELLED_BY_VALUE.test(type) || (NUMBER_FIELD.test(type) && /^[\d.:TWZe+-]+$/i.test(el.attribs["value"] ?? "")));
}

/** Characters read on each side of the place where two hidden elements meet. */
const MAX_OVERLAP = 2_000;
/** No pattern matches across it. */
const GAP = `${TEXT_BREAK}.|.${TEXT_BREAK}`;
/** Every finding repeats its label, so a page must not be able to make it long. */
const MAX_LABEL = 400;
const MAX_SELECTOR = 150;

function cut(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length)}…`;
}

function labelOfHidden(el: DomElement, { kind, selector }: HiddenByStyle): string {
  return `${kind} ${describe(el)}${selector === null ? "" : ` [css ${cut(selector, MAX_SELECTOR)}, heuristic]`}`;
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
function jsonStrings(written: string): string[] | null {
  // Without the no-break spaces and byte order marks that JSON.parse refuses and the JSON-LD parser drops.
  const value = written.trim();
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
  return collapseInside(keepBreaks ? value : value.replaceAll(TEXT_BREAK, " ")).trim();
}

/** The same with breaks and with the spaces at both ends. */
function collapseInside(value: string): string {
  return value.replace(/\s+/g, (space) => (space.includes(TEXT_BREAK) ? TEXT_BREAK : /^\uFEFF+$/.test(space) ? "\uFEFF" : " "));
}

/** A page must not be able to write the parser's own marker. Its twin U+2028 means the same in text and in names. */
export function withoutBreaks(html: string): string {
  return html.replace(/\u2029|&#(?:0*8233(?!\d)|x0*2029(?![\da-f]));?/gi, "\u2028");
}

function pushChildren(stack: unknown[], node: DomNode): void {
  if (!isParent(node)) return;
  for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
}
