import type * as cheerio from "cheerio";
import { elementsInside, indexText } from "./dom.js";

/**
 * HEURISTIC detection of reference prices: the struck-through "was" or
 * compare-at price shown next to the current one. People see them, so they
 * stay in the visible text, but they are not the price a product sells for.
 */

/** <s>, <del>, <strike>, or a class/id naming a reference price. */
const REFERENCE_TAGS = new Set(["s", "del", "strike"]);
const REFERENCE_NAME = /strike|compare|original|regular|list-?price|(^|[-_\s])was([-_\s]|$)/i;
/** A price element is short; longer text is a container that merely carries such a class. */
const MAX_REFERENCE_TEXT = 60;

export function extractReferencePriceTexts($: cheerio.CheerioAPI): string[] {
  const texts: string[] = [];
  const textOf = indexText($);
  // Document order: a parent is decided before its children.
  const taken = new Set<unknown>();
  for (const el of elementsInside($, "body")) {
    if (taken.has(el.parent)) {
      taken.add(el);
      continue;
    }
    const named = `${el.attribs["class"] ?? ""} ${el.attribs["id"] ?? ""}`;
    if (!REFERENCE_TAGS.has(el.tagName) && !REFERENCE_NAME.test(named)) continue;
    const text = textOf(el);
    if (text.length === 0 || text.length > MAX_REFERENCE_TEXT || !/\d/.test(text)) continue;
    taken.add(el);
    texts.push(text);
  }
  return texts;
}
