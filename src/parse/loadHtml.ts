import * as cheerio from "cheerio";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * Elements that may be open at once, <html> and <body> included. Browsers stop
 * nesting at about this depth, and real pages stay far below it (ADR-0008).
 */
export const MAX_OPEN_ELEMENTS = 512;

/**
 * Characters of markup the parser may copy per page. A formatting tag left open
 * is copied, attributes included, into every later block, so a few KB of HTML
 * can take gigabytes of memory. Tags written in the page do not count (ADR-0009).
 */
export const MAX_COPIED_MARKUP = 1_000_000;

const LIMIT_MESSAGES = {
  "too-deep": `its HTML nests more than ${MAX_OPEN_ELEMENTS} elements deep`,
  "too-many-copies": `its unclosed tags make the parser copy more than ${MAX_COPIED_MARKUP.toLocaleString("en-US")} characters of markup`,
};

export type PageLimitKind = keyof typeof LIMIT_MESSAGES;

/** The page's HTML goes over a limit of the parser, so it was not audited. */
export class PageLimitError extends Error {
  constructor(readonly kind: PageLimitKind) {
    super(`the page could not be audited: ${LIMIT_MESSAGES[kind]}`);
    this.name = "PageLimitError";
  }
}

/** Markup copied so far. Share one between a page and the parts of it that are parsed again. */
export interface CopyBudget {
  copied: number;
}

export function newCopyBudget(): CopyBudget {
  return { copied: 0 };
}

/**
 * Parse HTML from a page. Use this for all page content, never cheerio.load:
 * small pages can make parse5 run for minutes or use up the memory, so the
 * limits have to stop it while it parses. Throws a PageLimitError.
 */
export function loadHtml(html: string, budget: CopyBudget = newCopyBudget()): cheerio.CheerioAPI {
  return parseWithLimits(html, budget, (_partial, error) => {
    throw error;
  });
}

/** Like loadHtml, but over a limit it returns what was parsed up to there. */
export function loadHtmlUpToLimit(html: string): cheerio.CheerioAPI {
  return parseWithLimits(html, newCopyBudget(), (partial) => cheerio.load(partial));
}

type Document = ReturnType<typeof adapter.createDocument>;
type Attributes = Parameters<typeof adapter.createElement>[2];

function parseWithLimits(
  html: string,
  budget: CopyBudget,
  onLimit: (partial: Document, error: PageLimitError) => cheerio.CheerioAPI,
): cheerio.CheerioAPI {
  let open = 0;
  let document = adapter.createDocument();
  // parse5 creates a copy from the token of the original tag, so both get the same attribute array.
  const seen = new WeakSet<Attributes>();
  const treeAdapter: typeof adapter = {
    ...adapter,
    createDocument() {
      document = adapter.createDocument();
      return document;
    },
    createElement(tagName, namespaceURI, attrs) {
      if (seen.has(attrs)) {
        budget.copied += markupLength(tagName, attrs);
        if (budget.copied > MAX_COPIED_MARKUP) throw new PageLimitError("too-many-copies");
      } else {
        seen.add(attrs);
      }
      return adapter.createElement(tagName, namespaceURI, attrs);
    },
    onItemPush() {
      open += 1;
      if (open > MAX_OPEN_ELEMENTS) throw new PageLimitError("too-deep");
    },
    onItemPop() {
      open -= 1;
    },
  };
  try {
    const $ = cheerio.load(html, { treeAdapter });
    // cheerio keeps the adapter for later calls such as $.parseHTML, and elements
    // the page never closed may still be counted.
    open = 0;
    return $;
  } catch (error) {
    if (error instanceof PageLimitError) return onLimit(document, error);
    throw error;
  }
}

/** About the length of the start tag as written: `<b a=1>`. */
function markupLength(tagName: string, attrs: Attributes): number {
  let length = tagName.length + 2;
  for (const { name, value } of attrs) length += name.length + value.length + 1;
  return length;
}
