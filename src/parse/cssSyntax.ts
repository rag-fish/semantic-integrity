/**
 * CSS text as browsers split it, for the injection scan (ADR-0007). The page
 * writes the CSS, so everything here is one linear pass without recursion.
 */

/** Stands for a comment: it separates words in a declaration and nothing in a selector. */
export const COMMENT = "\u0001";
const WORD = /[a-z_]|[^\x00-\x7f]/i;
/** What JavaScript takes for whitespace and CSS does not. */
const FOREIGN_SPACE = /[^\S \t\n\r\f]/g;
/** Replaces such a character: part of a word, and no valid value. */
export const FOREIGN = "\ufffe";

export function hasForeignSpace(text: string): boolean {
  return text.search(FOREIGN_SPACE) !== -1;
}

/**
 * CSS without what would confuse a reader looking for structure: comments become
 * COMMENT, the address in a url() is dropped, and escaped letters are
 * written plainly (`\64 isplay` → `display`). Other escapes stay: an escaped
 * digit is not a number.
 */
export function cleanCss(css: string): string {
  const source = css.replaceAll(COMMENT, " ").replace(FOREIGN_SPACE, FOREIGN).replace(/\r\n?|\f/g, "\n");
  const parts: string[] = [];
  let quote = "";
  let index = 0;
  let copied = 0;
  let urlEnd: number | null = null;
  const replace = (end: number, text: string) => {
    parts.push(source.slice(copied, index), text);
    index = end;
    copied = end;
  };
  while (index < source.length) {
    const char = source[index] ?? "";
    if (char === "\\") {
      const hex = /^[\da-f]{1,6}/i.exec(source.slice(index + 1, index + 7))?.[0];
      const end = index + 1 + (hex?.length ?? 1);
      const written = hex === undefined ? (source[index + 1] ?? "") : fromCodePoint(Number.parseInt(hex, 16)).replace(FOREIGN_SPACE, FOREIGN);
      // One space after a hex escape belongs to it.
      replace(hex !== undefined && /\s/.test(source[end] ?? "") ? end + 1 : end, WORD.test(written) ? written : written === "\n" ? "" : `\\${written}`);
    } else if (quote !== "") {
      // A string that is not closed ends with its line.
      if (char === "\n") replace(index + 1, quote);
      if (char === quote || char === "\n") quote = "";
      if (char !== "\n") index += 1;
    } else if (char === '"' || char === "'") {
      quote = char;
      index += 1;
    } else if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      replace(end === -1 ? source.length : end + 2, COMMENT);
    } else if (char === "(" && /(?:^|[^\w-])url$/i.test(source.slice(Math.max(0, index - 4), index)) && (urlEnd = endOfUrl(source, index)) !== null) {
      replace(urlEnd, "(x)");
    } else index += 1;
  }
  parts.push(source.slice(copied), quote);
  return parts.join("");
}

/** Index after a url() that opens at `start`; null when a string in it is not all there is, or is not closed. */
function endOfUrl(source: string, start: number): number | null {
  let end = start + 1;
  while (/[ \t\n]/.test(source[end] ?? "")) end += 1;
  const quote = source[end];
  const isQuoted = quote === '"' || quote === "'";
  if (isQuoted) end += 1;
  while (end < source.length && source[end] !== (isQuoted ? quote : ")")) {
    if (isQuoted && source[end] === "\n") return null;
    end += source[end] === "\\" ? 2 : 1;
  }
  if (!isQuoted) return Math.min(end + 1, source.length);
  end += 1;
  while (/[ \t\n]/.test(source[end] ?? "")) end += 1;
  return source[end] === ")" ? end + 1 : null;
}

function fromCodePoint(code: number): string {
  return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
}

const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

/**
 * Call `visit` for every character of clean CSS that is not in a string, in
 * parentheses or brackets, or escaped. An unclosed parenthesis takes the rest
 * with it, as in browsers. Stops when `visit` returns true. In a style
 * attribute, where nothing nests, braces group like parentheses.
 */
export function scanCss(css: string, visit: (char: string, index: number) => boolean | void, start = 0, bracesGroup = false): void {
  const closers: string[] = [];
  for (let index = start; index < css.length; index += 1) {
    const char = css[index] ?? "";
    if (char === "\\") index += 1;
    else if (char === '"' || char === "'") index = endOfString(css, index);
    else if (closers.length > 0) {
      if (char === closers.at(-1)) closers.pop();
      else if (CLOSERS[char] !== undefined) closers.push(CLOSERS[char]);
    } else if (char === "(" || char === "[" || (bracesGroup && char === "{")) closers.push(CLOSERS[char] ?? "");
    else if (visit(char, index) === true) return;
  }
}

/** Index of the closing quote, or of the last character. */
export function endOfString(css: string, start: number): number {
  let index = start + 1;
  while (index < css.length && css[index] !== css[start]) index += css[index] === "\\" ? 2 : 1;
  return Math.min(index, css.length - 1);
}

/** Split clean CSS at a character that is not inside parentheses, brackets or strings. */
export function splitCss(css: string, separator: string, bracesGroup = false): string[] {
  const parts: string[] = [];
  let start = 0;
  const visit = (char: string, index: number) => {
    if (char !== separator) return;
    parts.push(css.slice(start, index).trim());
    start = index + 1;
  };
  scanCss(css, visit, 0, bracesGroup);
  parts.push(css.slice(start).trim());
  return parts;
}
