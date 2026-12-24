import { COMMENT, endOfString, FOREIGN, scanCss, splitCss } from "./cssSyntax.js";

/**
 * A selector rewritten to what cheerio matches the way browsers do. cheerio
 * also accepts jQuery's inventions, which are invalid CSS, and lacks some valid
 * pseudo-classes, so each part is checked.
 */
export interface Selector {
  /** For cheerio. */
  text: string;
  /** The same text as compounds with the combinators between them: " ", " > ", " ~ " or " + ". */
  parts: readonly string[];
  /** Part of it could not be evaluated and was dropped: it may match too much. */
  approximate: boolean;
  specificity: number;
  /** The most telling name of the element it is about: "tag.class", "#id", "tag" or "*". */
  key: string;
  /** The same for the compounds before it, all of which must be on the page. */
  outerKeys: readonly string[];
  /** The key says it all. */
  simple: boolean;
  /** It matches nothing when the page loads. */
  never: boolean;
  /** It can only match custom elements. */
  customOnly: boolean;
}

/** "invalid": browsers drop the whole rule. */
export type ReadSelector = Selector | "invalid";

const NAME = "-{0,2}(?:[a-z_\\u0080-\\uffff]|\\\\[^])(?:[\\w\\u0080-\\uffff-]|\\\\[^])*";
const PLAIN_PART =
  // The flag after an unquoted value needs a space, or it could also be read as part of the value.
  `[.#]${NAME}|\\[ ?${NAME} ?(?:[~|^$*]?= ?(?:(?:"[^"\\\\]*"|'[^'\\\\]*') ?(?:[is] ?)?|${NAME}(?: (?:[is] ?)?)?))?\\]|` +
  ":(?:hover|focus|focus-within|focus-visible|active|visited|target|checked|disabled|required|link|any-link|root|empty|(?:first|last|only)-(?:child|of-type))(?![\\w(-])|" +
  ":nth-(?:last-)?(?:child|of-type)\\( ?(?:odd|even|\\d+|[+-]?\\d*n(?: ?[+-] ?\\d+)?) ?\\)";
const COMBINATOR = "(?: ?[>+~] ?| )";
const compound = (part: string) => `(?:(?:${NAME}|\\*)(?:${part})*|(?:${part})+)`;
const complex = (part: string) => `${compound(part)}(?:${COMBINATOR}${compound(part)})*`;
const INNER = complex(PLAIN_PART);
const PLAIN_SELECTOR = new RegExp(
  `^${complex(`${PLAIN_PART}|:(?:not|is|where)\\( ?${INNER}(?: ?, ?${INNER})* ?\\)`)}(?:::?(?:before|after|first-line|first-letter)|::(?:selection|placeholder|marker|backdrop|file-selector-button|-webkit-[a-z-]+))?$`,
  "i",
);

/** Do all browsers accept it, beyond doubt? Only such a selector may undo a hiding rule. */
export function isPlainSelector(source: string): boolean {
  return source.length <= 500 && PLAIN_SELECTOR.test(source.replaceAll(COMMENT, "").replace(/\s+/g, " ").trim());
}

const ID = 1e6;
const CLASS = 1e3;
/** cheerio accepts more: "[a!=b]" and unquoted numbers. */
const ATTRIBUTE =
  /^\[\s*(?!-?\d)(?:\\[^]|[\w-]|[^\x00-\x7f])+\s*(?:[~|^$*]?=\s*(?:"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|-?(?:\\[^]|[a-z_]|[^\x00-\x7f])(?:\\[^]|[\w-]|[^\x00-\x7f])*)\s*(?:\s[is]\s*)?)?\]$/i;
/** Deeper parentheses are not evaluated. */
const MAX_DEPTH = 8;

const PSEUDO_ELEMENT =
  /^(?:before|after|first-line|first-letter|selection|placeholder|marker|backdrop|file-selector-button|cue|part|slotted|details-content|view-transition.*|highlight|target-text|-webkit-.*)$/;
/** States that no element is in before a person does something. */
const STATE =
  /^(?:host|host-context|hover|focus|focus-within|focus-visible|active|visited|target|target-within|fullscreen|-webkit-full-screen|modal|popover-open|user-invalid|user-valid|autofill|-webkit-autofill|picture-in-picture)$/;
/** cheerio agrees with browsers on these. */
const EVALUATED = /^(?:root|empty|(?:first|last|only)-(?:child|of-type)|nth-(?:last-)?(?:child|of-type)|checked|disabled|required|link|any-link)$/;
/** cheerio walks the page for these, which can take quadratic time. The option selected for being the first is not found. */
const SPELLED_OUT: ReadonlyMap<string, string> = new Map([
  ["checked", ":is(input[type=radio i][checked],input[type=checkbox i][checked],option[selected])"],
  ["disabled", ":is(:is(button,input,select,textarea,optgroup,option,fieldset)[disabled],optgroup[disabled] > option)"],
]);
/** Valid, but not evaluated here. */
const NOT_EVALUATED =
  /^(?:defined|lang|dir|scope|enabled|optional|read-only|read-write|placeholder-shown|default|indeterminate|in-range|out-of-range|valid|invalid|playing|paused|seeking|muted|open|current|past|future|state|-webkit-any-link)$/;

export function readSelector(source: string, quirks: boolean, depth = 0): ReadSelector {
  const css = source.replaceAll(COMMENT, "").trim();
  const text: string[] = [];
  const outerKeys: string[] = [];
  let approximate = false;
  let specificity = 0;
  let never = false;
  let customOnly = false;
  let compound = "";
  /** The compound has a part, perhaps one that was dropped. */
  let isOpen = false;
  let tag = "";
  let name = "";
  let isSimple = true;
  let combinator = "";
  const addPart = (part: string) => {
    if (!isOpen && combinator !== "") {
      if (text.length === 0) return false;
      text.push(combinator);
      outerKeys.push(`${tag}${name}` || "*");
      isSimple = false;
      combinator = "";
      tag = "";
      name = "";
      customOnly = false;
    }
    isOpen = true;
    compound += part;
    return true;
  };
  const endCompound = () => {
    if (!isOpen) return;
    // What was dropped may have stood alone.
    text.push(compound || "*");
    compound = "";
    isOpen = false;
  };

  let index = 0;
  while (index < css.length) {
    const char = css[index] ?? "";
    if (/[\s>+~]/.test(char)) {
      endCompound();
      if (/\s/.test(char)) combinator ||= " ";
      else if (combinator.trim() !== "") return "invalid";
      else combinator = ` ${char} `;
      index += 1;
      continue;
    }
    if (char === "*") {
      if (!addPart("*")) return "invalid";
      index += 1;
    } else if (char === "&") {
      if (!addPart("")) return "invalid";
      approximate = true;
      index += 1;
    } else if (char === "|") {
      // "*|p": the prefix was read as the tag.
      if (css[index + 1] === "|" || css[index + 1] === undefined) return "invalid";
      if (tag !== "") specificity -= 1;
      tag = "";
      compound = "";
      isOpen = false;
      isSimple = false;
      approximate = true;
      index += 1;
    } else if (char === "." || char === "#") {
      const word = identifier(css, index + 1);
      if (word === "") return "invalid";
      // cheerio takes such characters for spaces.
      const isRead = !word.includes(FOREIGN);
      approximate ||= !isRead;
      if (!addPart(!isRead ? "" : quirks ? `[${char === "." ? "class~" : "id"}="${plain(word).replace(/["\\]/g, "\\$&")}" i]` : `${char}${forCheerio(word)}`)) return "invalid";
      if (name === "") name = `${char}${quirks ? plain(word).toLowerCase() : plain(word)}`;
      else isSimple = false;
      specificity += char === "." ? CLASS : ID;
      index += 1 + word.length;
    } else if (char === "[") {
      let end = index + 1;
      while (end < css.length && css[end] !== "]") end = /["']/.test(css[end] ?? "") ? endOfString(css, end) + 1 : end + (css[end] === "\\" ? 2 : 1);
      const attribute = css.slice(index, end + 1);
      if (!ATTRIBUTE.test(attribute) || !addPart(attribute)) return "invalid";
      isSimple = false;
      specificity += CLASS;
      index = end + 1;
    } else if (char === ":") {
      const isElement = css[index + 1] === ":";
      const word = identifier(css, index + (isElement ? 2 : 1)).toLowerCase();
      index += word.length + (isElement ? 2 : 1);
      let args: string | null = null;
      if (css[index] === "(") {
        const end = endOfGroup(css, index);
        args = css.slice(index + 1, end);
        index = end + 1;
      }
      if (isElement || /^(?:before|after|first-line|first-letter)$/.test(word)) {
        if (!PSEUDO_ELEMENT.test(word)) return "invalid";
        never = true;
        continue;
      }
      const pseudo = word === "checked" && tag === "option" ? readPseudo("default", args, quirks, depth) : readPseudo(word, args, quirks, depth);
      if (pseudo === "invalid") return "invalid";
      approximate ||= pseudo.approximate;
      specificity += pseudo.specificity;
      never ||= pseudo.never === true;
      if (!addPart(pseudo.text)) return "invalid";
      customOnly ||= pseudo.customOnly === true;
      isSimple = false;
    } else {
      const word = css.startsWith("-->", index) ? "" : identifier(css, index);
      if (word === "" || isOpen) return "invalid";
      if (!addPart(forCheerio(word))) return "invalid";
      tag = plain(word).toLowerCase();
      specificity += 1;
      index += word.length;
    }
  }
  if (!isOpen && !never) return "invalid";
  endCompound();
  return { text: text.join("").trim(), parts: text, approximate, specificity, key: `${tag}${name}` || "*", outerKeys, simple: isSimple && !quirks && !approximate, never, customOnly };
}

type Pseudo = { text: string; approximate: boolean; specificity: number; never?: boolean; customOnly?: boolean };

function readPseudo(word: string, args: string | null, quirks: boolean, depth: number): Pseudo | "invalid" {
  const dropped: Pseudo = { text: "", approximate: true, specificity: CLASS };
  const never: Pseudo = { text: "", approximate: false, specificity: CLASS, never: true };
  if (/^(?:is|where|not|has|matches|-webkit-any)$/.test(word)) {
    if (args === null) return "invalid";
    if (depth >= MAX_DEPTH) return dropped;
    const isHas = word === "has";
    // Elements that wait for a script to define them.
    if (word === "not" && args.trim() === ":defined") return { ...dropped, customOnly: true };
    const list = splitCss(args, ",").map((arg) => {
      const relative = isHas ? /^[>+~]/.exec(arg)?.[0] : undefined;
      const read = readSelector(relative === undefined ? arg : arg.slice(1), quirks, depth + 1);
      return typeof read === "string" || relative === undefined ? read : { ...read, text: `${relative} ${read.text}` };
    });
    // :is() and :where() skip an invalid argument; the others are invalid with it.
    if ((isHas || word === "not") && list.includes("invalid")) return "invalid";
    const valid = list.filter((arg) => typeof arg !== "string");
    const specificity = word === "where" ? 0 : valid.reduce((most, arg) => Math.max(most, arg.specificity), 0);
    const read = valid.filter((arg) => !arg.never);
    const approximate = read.some((arg) => arg.approximate);
    if (word === "not") {
      if (read.length === 0) return { text: "", approximate: false, specificity };
      // An argument that may match too much would exclude too much.
      const exact = read.filter((arg) => !arg.approximate);
      return { text: exact.length === 0 ? "" : `:not(${exact.map((arg) => arg.text).join(",")})`, approximate, specificity };
    }
    if (read.length === 0) return { ...never, specificity };
    return { text: `:${isHas ? "has" : "is"}(${read.map((arg) => arg.text).join(",")})`, approximate, specificity };
  }
  if (STATE.test(word)) return never;
  if (EVALUATED.test(word)) {
    const written = SPELLED_OUT.get(word);
    if (written !== undefined) return args === null ? { text: written, approximate: false, specificity: CLASS } : "invalid";
    if (!word.startsWith("nth-")) return args === null ? { text: `:${word}`, approximate: false, specificity: CLASS } : "invalid";
    if (args === null) return "invalid";
    const formula = args.trim().toLowerCase();
    if (/^(?:odd|even|[+-]?\d+|[+-]?\d*n(?:\s*[+-]\s*\d+)?)$/.test(formula)) return { text: `:${word}(${formula})`, approximate: false, specificity: CLASS };
    return /\sof\s/.test(formula) ? dropped : "invalid";
  }
  return NOT_EVALUATED.test(word) ? dropped : "invalid";
}

/** cheerio reads "\\1" as a hex escape; here it stands for the digit. */
function forCheerio(word: string): string {
  return word.replace(/\\(\d)/g, "\\3$1 ");
}

/** The name that starts here, escapes included; "" when there is none. */
function identifier(css: string, start: number): string {
  let end = start;
  while (end < css.length) {
    if (css[end] === "\\") end += 2;
    else if (/[\w-]|[^\x00-\x7f]/.test(css[end] ?? "")) end += 1;
    else break;
  }
  const word = css.slice(start, end);
  return /^(?:-?\d|-$)/.test(word) ? "" : word;
}

function plain(word: string): string {
  return word.replace(/\\([\s\S])/g, "$1");
}

/** Index of the parenthesis that closes the one at `start`, or the end. */
function endOfGroup(css: string, start: number): number {
  let end = css.length;
  scanCss(
    css,
    (char, index) => {
      if (char !== ")") return false;
      end = index;
      return true;
    },
    start + 1,
  );
  return end;
}
