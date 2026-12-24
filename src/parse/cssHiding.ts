/**
 * HEURISTIC extraction of CSS rules that hide content (ADR-0004 addendum C).
 *
 * Deliberately not a CSS engine: there is no cascade, specificity or
 * inheritance. Only top-level rules with a simple selector (.class, #id,
 * tag.class, tag#id) are read, and only these declarations count as hiding:
 * - `display: none` or `visibility: hidden`               → "css-hidden"
 * - position:absolute + clip/clip-path + 1px width/height  → "sr-only"
 *
 * Rules inside @media/@supports/@container never hide (they are conditional).
 * They are read only to find classes that *show* content at a breakpoint, so
 * the common responsive pattern `class="hidden md:block"` is not misread.
 */

export type CssHidingKind = "css-hidden" | "sr-only";

export interface SimpleSelector {
  tag: string | null;
  /** Unescaped class name, e.g. "md:block". */
  className: string | null;
  id: string | null;
}

export interface HidingRule {
  selector: SimpleSelector;
  kind: CssHidingKind;
  /** The selector as written, for the report. */
  source: string;
}

export interface CssHidingRules {
  rules: HidingRule[];
  /** Classes that set a visible display value inside a conditional block. */
  responsiveShowClasses: Set<string>;
}

interface CssBlock {
  prelude: string;
  body: string;
}

const CONDITIONAL_AT_RULE = /^@(media|supports|container)\b/i;
const IDENT = "(?:\\\\.|[\\w-])+";
const SIMPLE_SELECTOR = new RegExp(`^([a-z][a-z0-9-]*)?(?:\\.(${IDENT})|#(${IDENT}))$`, "i");

export function parseCssHidingRules(sheets: string[]): CssHidingRules {
  const result: CssHidingRules = { rules: [], responsiveShowClasses: new Set() };
  for (const sheet of sheets) {
    for (const block of splitBlocks(stripComments(sheet))) {
      if (block.prelude.startsWith("@")) {
        if (CONDITIONAL_AT_RULE.test(block.prelude)) collectResponsiveShows(block.body, result.responsiveShowClasses);
        continue;
      }
      const kind = hidingKind(parseDeclarations(block.body));
      if (kind === null) continue;
      for (const source of block.prelude.split(",").map((s) => s.trim())) {
        const selector = parseSimpleSelector(source);
        if (selector) result.rules.push({ selector, kind, source });
      }
    }
  }
  return result;
}

export function parseSimpleSelector(source: string): SimpleSelector | null {
  const match = SIMPLE_SELECTOR.exec(source);
  if (!match) return null;
  return {
    tag: match[1]?.toLowerCase() ?? null,
    className: match[2] !== undefined ? unescape(match[2]) : null,
    id: match[3] !== undefined ? unescape(match[3]) : null,
  };
}

/** Real sheets nest a few conditions; a hostile one must not exhaust the stack. */
const MAX_NESTING = 50;

function collectResponsiveShows(css: string, into: Set<string>, depth = 0): void {
  if (depth > MAX_NESTING) return;
  for (const block of splitBlocks(css)) {
    if (block.prelude.startsWith("@")) {
      collectResponsiveShows(block.body, into, depth + 1);
      continue;
    }
    const display = parseDeclarations(block.body).get("display");
    if (display === undefined || display === "none") continue;
    for (const source of block.prelude.split(",")) {
      const className = parseSimpleSelector(source.trim())?.className;
      if (className) into.add(className);
    }
  }
}

function hidingKind(declarations: Map<string, string>): CssHidingKind | null {
  if (declarations.get("display") === "none" || declarations.get("visibility") === "hidden") return "css-hidden";
  const clipped = /rect\(/.test(declarations.get("clip") ?? "") || /inset\(/.test(declarations.get("clip-path") ?? "");
  const onePixel = declarations.get("width") === "1px" || declarations.get("height") === "1px";
  if (declarations.get("position") === "absolute" && clipped && onePixel) return "sr-only";
  return null;
}

/** Lowercased property → lowercased value, `!important` dropped; the last one wins. */
function parseDeclarations(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const part of body.split(";")) {
    const separator = part.indexOf(":");
    if (separator === -1) continue;
    const property = part.slice(0, separator).trim().toLowerCase();
    const value = part.slice(separator + 1).replace(/!important/i, "").trim().toLowerCase();
    if (property) declarations.set(property, value);
  }
  return declarations;
}

/**
 * Split CSS into top-level `prelude { body }` blocks, honoring nested braces.
 * Statement at-rules (`@import …;`) and stray text are skipped.
 */
function splitBlocks(css: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  let preludeStart = 0;
  let index = 0;
  while (index < css.length) {
    const char = css[index];
    if (char === ";") {
      preludeStart = index + 1;
    } else if (char === "{") {
      const end = matchingBrace(css, index);
      blocks.push({ prelude: css.slice(preludeStart, index).trim(), body: css.slice(index + 1, end) });
      index = end;
      preludeStart = end + 1;
    }
    index += 1;
  }
  return blocks;
}

/** Index of the "}" that closes the "{" at `open` (or the end of the text). */
function matchingBrace(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") depth -= 1;
    if (depth === 0) return i;
  }
  return css.length;
}

function stripComments(css: string): string {
  const parts: string[] = [];
  let copied = 0;
  for (let start = css.indexOf("/*"); start !== -1; start = css.indexOf("/*", copied)) {
    const end = css.indexOf("*/", start + 2);
    if (end === -1) break;
    parts.push(css.slice(copied, start));
    copied = end + 2;
  }
  return parts.join("") + css.slice(copied);
}

/** `md\:block` → `md:block`. */
function unescape(identifier: string): string {
  return identifier.replace(/\\(.)/g, "$1");
}
