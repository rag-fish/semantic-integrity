import { TEXT_BREAK } from "../text/readings.js";
import { indexTextWithBreaks, type DomElement, type DomNode } from "./dom.js";

/** No pattern matches across it. */
export const GAP = `${TEXT_BREAK}.|.${TEXT_BREAK}`;
/** Longest run of text on one side of a seam that a match is looked for in. */
export const MAX_OVERLAP = 2_000;
/** Marks of cookie banners on a "text/plain" script that they run once people agree. */
const CONSENT_CLASS = /(?:^|\s)(?:optanon-category-|_iub_cs_activate|cmplz-)/;
const CONSENT_ATTRIBUTE = /^data-(?:cookie-?consent|cookie-?category|category|usercentrics)$/;
/** Script types that run, configure the browser, or are run by a loader ("a1b2-text/javascript", "text/babel", those of page speed plugins). */
const EXECUTABLE_TYPE = /^(?:|module|importmap|speculationrules|(?:[\w-]+-)?(?:text|application)\/(?:x-)?(?:java|ecma|j|live)script(?:1\.\d)?|text\/(?:babel|jsx|typescript|partytown|psajs|rocketscript)|(?:litespeed|nitropack)\/(?:java|inline)script|rocketlazyloadscript|pmdelayedscript)$/;

/** A script that browsers do not run: its text is data. */
export function isDataScript(el: DomElement): boolean {
  const { type, language } = el.attribs;
  const written = (type ?? (language ? `text/${language}` : "")).trim().toLowerCase();
  if (written === "text/plain" && (CONSENT_CLASS.test(el.attribs["class"] ?? "") || Object.keys(el.attribs).some((name) => CONSENT_ATTRIBUTE.test(name)))) return false;
  return !EXECUTABLE_TYPE.test(written);
}

/** Scripts that run, and styles. */
function isRunningCode(el: DomElement): boolean {
  return el.tagName === "style" || (el.tagName === "script" && !isDataScript(el));
}

/**
 * The strings of a JSON object or array, keys included; null when the value is
 * not one. Read from the source, because parsing drops repeated keys.
 */
export function jsonStrings(written: string, minLength: number): string[] | null {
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
    if (end - start > minLength) strings.push(JSON.parse(value.slice(start, end + 1)) as string);
    start = value.indexOf('"', end + 1);
  }
  return strings;
}

/** The text of a data script. No phrase runs from one JSON string to the next. */
function textInData(data: string): string {
  return jsonStrings(data, 0)?.map((text) => text.replaceAll(TEXT_BREAK, " ")).join(GAP) ?? data;
}

/**
 * Lookup for the text of any node below `root` as a model finds it in the
 * source: as written, with raw markup and data scripts, without code that runs.
 */
export function indexForScan(root: DomNode | undefined, isLeftOut: (el: DomElement) => boolean = () => false): (node: DomNode | undefined) => string {
  const isScript = (node: unknown) => (node as DomElement | null)?.type === "script";
  const textOf = indexTextWithBreaks(root, (el) => isRunningCode(el) || isLeftOut(el), (text, parent) => (isScript(parent) ? textInData(text) : text));
  return (node) => collapse(textOf(node), true);
}

/**
 * Collapse whitespace. JavaScript's \s includes U+FEFF, which is invisible, not
 * a space: it stays inside a word.
 */
export function collapse(value: string, keepBreaks = false): string {
  return collapseInside(keepBreaks ? value : value.replaceAll(TEXT_BREAK, " ")).trim();
}

/** Both ends of a text whose middle is read elsewhere. */
export function endsOf(text: string): string {
  return text.length <= 2 * MAX_OVERLAP ? text : `${text.slice(0, MAX_OVERLAP)}${GAP}${text.slice(-MAX_OVERLAP)}`;
}

/** The same with breaks and with the spaces at both ends. */
export function collapseInside(value: string): string {
  return value.replace(/\s+/g, (space) => (space.includes(TEXT_BREAK) ? TEXT_BREAK : /^\uFEFF+$/.test(space) ? "\uFEFF" : " "));
}
