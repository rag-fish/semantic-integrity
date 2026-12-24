import * as cheerio from "cheerio";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * Elements that may be open at once, <html> and <body> included. Browsers stop
 * nesting at about this depth, and real pages stay far below it (ADR-0008).
 */
export const MAX_OPEN_ELEMENTS = 512;

/** The page's HTML goes over a limit of the parser, so it was not audited. */
export class PageLimitError extends Error {
  readonly kind = "too-deep";

  constructor() {
    super(`the page could not be audited: its HTML nests more than ${MAX_OPEN_ELEMENTS} elements deep`);
    this.name = "PageLimitError";
  }
}

/**
 * Parse HTML from a page. Use this for all page content, never cheerio.load:
 * parse5's cost grows with the square of the nesting depth, so the limit has to
 * stop it while it parses. Throws a PageLimitError over MAX_OPEN_ELEMENTS.
 */
export function loadHtml(html: string): cheerio.CheerioAPI {
  return parseWithLimit(html, (_partial, error) => {
    throw error;
  });
}

/** Like loadHtml, but over the limit it returns what was parsed up to there. */
export function loadHtmlUpToLimit(html: string): cheerio.CheerioAPI {
  return parseWithLimit(html, (partial) => cheerio.load(partial));
}

type Document = ReturnType<typeof adapter.createDocument>;

function parseWithLimit(
  html: string,
  onLimit: (partial: Document, error: PageLimitError) => cheerio.CheerioAPI,
): cheerio.CheerioAPI {
  let open = 0;
  let document = adapter.createDocument();
  const treeAdapter: typeof adapter = {
    ...adapter,
    createDocument() {
      document = adapter.createDocument();
      return document;
    },
    onItemPush() {
      open += 1;
      if (open > MAX_OPEN_ELEMENTS) throw new PageLimitError();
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
