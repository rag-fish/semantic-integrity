import type * as cheerio from "cheerio";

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
const TAKEN = "data-semantic-integrity-reference";

export function extractReferencePriceTexts($: cheerio.CheerioAPI): string[] {
  const texts: string[] = [];
  $("body s, body del, body strike, body [class], body [id]").each((_, el) => {
    const node = $(el);
    const named = `${node.attr("class") ?? ""} ${node.attr("id") ?? ""}`;
    if (!REFERENCE_TAGS.has(el.tagName) && !REFERENCE_NAME.test(named)) return;
    if (node.parents(`[${TAKEN}]`).length > 0) return;
    const text = node.text().replace(/\s+/g, " ").trim();
    if (text.length === 0 || text.length > MAX_REFERENCE_TEXT || !/\d/.test(text)) return;
    node.attr(TAKEN, "");
    texts.push(text);
  });
  return texts;
}
