import type * as cheerio from "cheerio";
import { parseColor } from "./cssColor.js";
import type { DomElement } from "./dom.js";

/**
 * Which declarations apply to an element, for the injection scan only
 * (ADR-0007 section 2). Layers keep the simpler reading in cssHiding.ts.
 *
 * Covers the properties in PROPERTIES, full selectors, importance, layers,
 * specificity and order, at a few common screen sizes. Where something cannot
 * be evaluated (an unknown pseudo-class, a container query, too much work), the
 * rule may hide an element but never show one, so doubt leads to a scan.
 *
 * The page writes the CSS: parsing is linear and never recurses, and matching
 * has a budget.
 */

/** Width and height of the screens a style is tried on: phone, tablet, laptop, desktop. */
const SCREENS = [[390, 844], [820, 1180], [1440, 900], [1920, 1080]] as const;
/** Element tests, weighted by how far a selector may walk, before rules count as matching. */
const MATCH_BUDGET = 10_000_000;
/** A longer nested selector is read without its parents; a longer media query is not evaluated. */
const MAX_SELECTOR_LENGTH = 2_000;

export interface Declaration {
  value: string;
  important: boolean;
}
type Declarations = Map<string, Declaration>;

interface StyleRule {
  selector: string;
  declarations: Declarations;
  /** Whether the rule applies, per screen. */
  active: readonly boolean[];
  approximate: boolean;
  layer: number;
  specificity: number;
  order: number;
}

/** The winning value of a property, and the selector it comes from (null: the style attribute). */
export interface StyleValue {
  value: string;
  selector: string | null;
}
export type Style = ReadonlyMap<string, StyleValue>;

/** One style per screen; the same object where screens do not differ. */
export type StylesOf = (el: DomElement) => readonly Style[];

/** Property as written → the names it is kept under. */
const PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  background: ["background-color", "background-image"],
  "background-color": ["background-color"],
  "background-image": ["background-image"],
  "background-clip": ["background-clip"],
  "-webkit-background-clip": ["background-clip"],
  color: ["color"],
  "-webkit-text-fill-color": ["text-fill"],
  font: ["font-size"],
  inset: ["left"],
};
for (const name of [
  "display", "visibility", "content-visibility", "opacity", "font-size", "transform", "scale", "position", "left", "top", "right",
  "text-indent", "margin-left", "clip", "clip-path", "width", "height", "max-height", "overflow",
]) {
  (PROPERTIES as Record<string, readonly string[]>)[name] = [name];
}

const UNRESOLVED = /\b(?:var|calc|env|min|max|clamp)\(/;
const GLOBAL_KEYWORD = /^(?:inherit|initial|unset|revert|revert-layer)$/;
const LENGTH = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:[a-z]+|%)?$/;
/** Browsers drop a declaration with an invalid value, so one must not undo a valid one before it. */
const VALID: Readonly<Record<string, RegExp>> = {
  display: /^(?:none|contents|block|inline|flow-root|flex|grid|list-item|table(?:-[a-z-]+)?|inline-(?:block|flex|grid|table)|ruby(?:-[a-z-]+)?|math|-webkit-(?:inline-)?box|(?:block|inline) (?:flow|flow-root|flex|grid|table))$/,
  visibility: /^(?:visible|hidden|collapse)$/,
  "content-visibility": /^(?:visible|hidden|auto)$/,
  opacity: LENGTH,
  "font-size": /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[a-z]+|%)?|(?:x{1,3}-)?(?:small|large)|medium|smaller|larger)$/,
  transform: /^(?:none|(?:[a-z0-9]+\([^()]*\)\s*)+)$/,
  scale: /^(?:none|(?:[\d.+-]+%?\s*){1,3})$/,
  position: /^(?:static|relative|absolute|fixed|sticky|-webkit-sticky)$/,
};

/** Declarations of a style attribute or rule body, relevant properties only; the last one wins, unless less important. */
export function parseInlineStyle(css: string): Declarations {
  const declarations: Declarations = new Map();
  let start = 0;
  scanCss(css, (char, index) => {
    if (char !== ";") return;
    addDeclaration(declarations, css.slice(start, index));
    start = index + 1;
  });
  addDeclaration(declarations, css.slice(start));
  return declarations;
}

function addDeclaration(into: Declarations, source: string): void {
  const colon = source.indexOf(":");
  if (colon === -1) return;
  const property = withoutComments(source.slice(0, colon)).trim().toLowerCase();
  if (!Object.hasOwn(PROPERTIES, property)) return;
  const written = withoutComments(source.slice(colon + 1)).replace(/\s+/g, " ").trim().toLowerCase();
  const important = /! ?important$/.test(written);
  let value = written.replace(/ ?! ?important$/, "");
  if (value === "") return;
  if (property === "font") value = /(?:^| )((?:[\d.]+(?:[a-z]+|%)?)|(?:x{1,2}-)?(?:small|large)|medium)(?: ?\/|$| )/.exec(value.replace(/^\d00 /, ""))?.[1] ?? "medium";
  for (const name of PROPERTIES[property] ?? []) {
    const valid = UNRESOLVED.test(value) || GLOBAL_KEYWORD.test(value) || isValid(property, value);
    if (valid && (important || !into.get(name)?.important)) into.set(name, { value, important });
  }
}

function isValid(property: string, value: string): boolean {
  if (/color$/.test(property)) return parseColor(value) !== null || value === "currentcolor" || /^[a-z-]+\(/.test(value);
  return VALID[property]?.test(value) ?? true;
}

/** Could the declaration help to hide text? Only these count in a rule that cannot be evaluated. */
function mayHide(name: string, value: string): boolean {
  switch (name) {
    case "display": return value === "none";
    case "visibility": return value === "hidden" || value === "collapse";
    case "content-visibility":
    case "overflow": return value.includes("hidden");
    case "opacity":
    case "font-size": return Number.parseFloat(value) <= 1;
    case "position": return value === "absolute" || value === "fixed";
    case "width":
    case "height":
    case "max-height": return /^[01](?:px)?$/.test(value);
    case "left":
    case "top":
    case "right":
    case "text-indent":
    case "margin-left": return value.startsWith("-");
    case "transform": return /scale|matrix/.test(value);
    case "scale": return value !== "none";
    case "clip":
    case "clip-path": return value !== "none" && value !== "auto";
    default: return false;
  }
}

/**
 * Call `visit` for every character of the CSS that is structure: not inside a
 * comment, a string, parentheses, brackets, or after a backslash.
 */
function scanCss(css: string, visit: (char: string, index: number) => void): void {
  let depth = 0;
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index] ?? "";
    if (char === "\\") index += 1;
    else if (char === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      if (end === -1) return;
      index = end + 1;
    } else if (char === '"' || char === "'") {
      // A string ends at its quote; an unclosed one ends at the line break.
      for (index += 1; index < css.length && css[index] !== char && css[index] !== "\n"; index += 1) if (css[index] === "\\") index += 1;
    } else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0) visit(char, index);
    // An unclosed parenthesis must not swallow the rest of the sheet.
    else if (char === "{" || char === "}") {
      depth = 0;
      visit(char, index);
    }
  }
}

function withoutComments(css: string): string {
  let start = css.indexOf("/*");
  if (start === -1) return css;
  const parts: string[] = [];
  let end = 0;
  while (start !== -1) {
    parts.push(css.slice(end, start));
    const close = css.indexOf("*/", start + 2);
    end = close === -1 ? css.length : close + 2;
    start = css.indexOf("/*", end);
  }
  return [...parts, css.slice(end)].join(" ");
}

/** An open block: a style rule, or an at-rule around or inside one. */
interface Block {
  /** Null outside any style rule. */
  selector: string | null;
  declarations: Declarations;
  active: readonly boolean[];
  approximate: boolean;
  layer: string;
  skipped: boolean;
}

const EVERY_SCREEN: readonly boolean[] = SCREENS.map(() => true);
const LAST_SCREEN: readonly boolean[] = SCREENS.map((_, index) => index === SCREENS.length - 1);

function parseRules(sheets: string[]): StyleRule[] {
  const rules: StyleRule[] = [];
  /** Cascade layers by first appearance; later ones win, and unlayered rules win over all. */
  const layers = new Map<string, number>();
  const layerRank = (name: string) => {
    if (name === "") return Number.MAX_SAFE_INTEGER;
    const known = layers.get(name) ?? layers.size;
    layers.set(name, known);
    return known;
  };
  for (const css of sheets) {
    const root: Block = { selector: null, declarations: new Map(), active: EVERY_SCREEN, approximate: false, layer: "", skipped: false };
    const open: Block[] = [root];
    let start = 0;
    const close = (block: Block) => {
      if (block.skipped || block.selector === null || block.declarations.size === 0) return;
      for (const selector of splitOutside(block.selector, ",")) {
        if (selector !== "") addRule(rules, selector, block, layerRank(block.layer));
      }
    };
    scanCss(css, (char, index) => {
      if (char !== "{" && char !== "}" && char !== ";") return;
      const block = open.at(-1) ?? root;
      const source = css.slice(start, index);
      start = index + 1;
      if (char === "{") {
        open.push(openBlock(withoutComments(source).trim(), block));
        return;
      }
      if (!block.skipped) {
        if (block.selector !== null) addDeclaration(block.declarations, source);
        const names = char === ";" ? /^\s*@layer\s+([^{]+)$/i.exec(source)?.[1] : undefined;
        for (const name of names?.split(",") ?? []) layerRank(name.trim());
      }
      if (char === "}" && open.length > 1) close(open.pop() ?? root);
    });
    // Browsers close what a sheet leaves open.
    const last = open.at(-1);
    if (last !== undefined && last.selector !== null && !last.skipped) addDeclaration(last.declarations, css.slice(start));
    for (const block of open.reverse()) close(block);
  }
  return rules;
}

function openBlock(prelude: string, outer: Block): Block {
  const block: Block = { ...outer, declarations: new Map() };
  if (outer.skipped) return block;
  if (!prelude.startsWith("@")) return { ...block, ...nestSelector(prelude, outer) };
  const [, name = "", condition = ""] = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude) ?? [];
  switch (name.toLowerCase()) {
    case "media": {
      const { active, approximate } = evaluateMedia(condition);
      return { ...block, active: outer.active.map((on, i) => on && active[i] === true), approximate: outer.approximate || approximate };
    }
    case "supports":
      return { ...block, approximate: outer.approximate || /\bnot\b/i.test(condition) };
    case "container":
      // Shown in some container counts as shown; hidden in some does not count as hidden.
      return { ...block, active: outer.active.map((on, i) => on && LAST_SCREEN[i] === true) };
    case "layer":
      return { ...block, layer: [outer.layer, condition || "(anonymous)"].filter(Boolean).join(".") };
    case "scope":
      return { ...block, approximate: true };
    default:
      return { ...block, skipped: true };
  }
}

function nestSelector(selector: string, outer: Block): Pick<Block, "selector" | "approximate"> {
  if (outer.selector === null) return { selector, approximate: outer.approximate };
  if (outer.selector.length + selector.length > MAX_SELECTOR_LENGTH) {
    return { selector: selector.replaceAll("&", "*"), approximate: true };
  }
  // A parent nobody is hovering over yet must not take the others in its list with it.
  const parents = splitOutside(outer.selector, ",").filter((part) => !STATE.test(part.replace(NEGATION, "")));
  if (parents.length === 0) return { selector: null, approximate: outer.approximate };
  const parent = `:is(${parents.join(",")})`;
  const nested = splitOutside(selector, ",").map((part) =>
    part.includes("&") ? part.replaceAll("&", () => parent) : `${parent} ${part}`,
  );
  return { selector: nested.join(","), approximate: outer.approximate };
}

/** Split at a character that is not inside parentheses, brackets or strings. */
function splitOutside(source: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  scanCss(source, (char, index) => {
    if (char !== separator) return;
    parts.push(source.slice(start, index).trim());
    start = index + 1;
  });
  parts.push(source.slice(start).trim());
  return parts;
}

/** Pseudo-classes that depend on what a person does; nothing matches them when the page loads. */
const STATE = /:(?:hover|focus(?:-within|-visible)?|active|visited|target(?:-within)?|fullscreen|modal|popover-open|user-invalid|user-valid|autofill)\b/i;
const NEGATION = /:not\([^()]*\)/gi;
/** What cheerio evaluates as browsers do. It also accepts jQuery's own, such as :contains, which are invalid CSS. */
const KNOWN_PSEUDO =
  /^(?:is|where|not|has|root|empty|(?:first|last|only)-(?:child|of-type)|nth-(?:last-)?(?:child|of-type)|checked|disabled|enabled|required|optional|link|any-link)$/i;

function addRule(rules: StyleRule[], source: string, block: Block, layer: number): void {
  // Pseudo-elements are not the element's own text.
  if (/::|:(?:before|after|first-line|first-letter)\b/i.test(source)) return;
  const positive = source.replace(NEGATION, "");
  if (STATE.test(positive)) return;
  let approximate = block.approximate;
  // A state inside :not() holds when the page loads; an unknown pseudo-class may hold.
  const selector = source
    .replace(NEGATION, (negation, at: number) => (STATE.test(negation) ? unconstrained(source, at) : negation))
    .replace(/(?<!\\):([a-z-]+)(?:\([^()]*\))?/gi, (pseudo, name: string, at: number, whole: string) => {
      if (KNOWN_PSEUDO.test(name)) return pseudo;
      approximate = true;
      return unconstrained(whole, at);
    });
  const declarations = approximate
    ? new Map([...block.declarations].filter(([name, { value }]) => mayHide(name, value)))
    : block.declarations;
  if (declarations.size === 0 || !block.active.includes(true)) return;
  rules.push({ selector, declarations, active: block.active, approximate, layer, specificity: specificityOf(selector), order: rules.length });
}

/** What replaces a dropped pseudo-class: "*" where it stood alone. */
function unconstrained(selector: string, at: number): string {
  return at === 0 || /[\s>+~(,]/.test(selector[at - 1] ?? "") ? "*" : "";
}

function specificityOf(selector: string): number {
  const plain = selector.replace(/:where\([^()]*\)/gi, "").replace(/\\./g, "x").replace(/"[^"]*"|'[^']*'/g, "");
  const count = (pattern: RegExp) => Math.min(999, plain.match(pattern)?.length ?? 0);
  return count(/#[\w-]/g) * 1e6 + count(/\.[\w-]|\[|:(?!is|not|has|where)[a-z]/gi) * 1e3 + count(/(?:^|[\s>+~(,])[a-z]/gi);
}

/** Whether a media query list holds, per screen; `approximate` when part of it is unknown. */
function evaluateMedia(source: string): { active: boolean[]; approximate: boolean } {
  if (source.length > MAX_SELECTOR_LENGTH) return { active: [...EVERY_SCREEN], approximate: true };
  let approximate = false;
  const queries = source.toLowerCase().split(",").map((query) => query.trim());
  const active = SCREENS.map(([width, height]) =>
    queries.some((query) => {
      const negated = /^not\s+(?!\()/.test(query);
      const parts = query.replace(/^(?:not|only)\s+(?!\()/, "").split(/\s+and\s+/);
      const holds = parts.every((part) => {
        const result = mediaFeature(part.trim(), width, height);
        if (result === null) approximate = true;
        return result ?? !negated;
      });
      return holds !== negated;
    }),
  );
  return { active, approximate };
}

/** One part of a media query; null when unknown. */
function mediaFeature(part: string, width: number, height: number): boolean | null {
  if (part === "" || part === "all" || part === "screen") return true;
  if (/^[a-z-]+$/.test(part)) return false;
  const feature = /^\(\s*([^()]*?)\s*\)$/.exec(part)?.[1];
  if (feature === undefined) return null;
  const limit = /^(min|max)-(?:device-)?(width|height)\s*:\s*([\d.]+)(px|r?em)?$/.exec(feature);
  if (limit) {
    const size = limit[2] === "width" ? width : height;
    const value = toPixels(limit[3], limit[4]);
    return limit[1] === "min" ? size >= value : size <= value;
  }
  const range = /^(?:([\d.]+)(px|r?em)?\s*(<=?|>=?)\s*)?(width|height)(?:\s*(<=?|>=?)\s*([\d.]+)(px|r?em)?)?$/.exec(feature);
  if (range) {
    const size = range[4] === "width" ? width : height;
    const before = range[3] === undefined || compare(toPixels(range[1], range[2]), range[3], size);
    return before && (range[5] === undefined || compare(size, range[5], toPixels(range[6], range[7])));
  }
  if (/^orientation\s*:/.test(feature)) return feature.endsWith("portrait") === height >= width;
  const [name = "", value = ""] = feature.split(/\s*:\s*/);
  if (name.startsWith("prefers-")) return value === "no-preference" || value === "light";
  if (/^(?:any-)?(?:hover|pointer)$/.test(name)) return value === "hover" || value === "fine" || value === "";
  if (name === "scripting") return value === "enabled";
  return null;
}

function toPixels(value: string | undefined, unit: string | undefined): number {
  return Number(value) * (unit === "em" || unit === "rem" ? 16 : 1);
}

function compare(left: number, operator: string, right: number): boolean {
  if (operator === "<") return left < right;
  if (operator === "<=") return left <= right;
  return operator === ">" ? left > right : left >= right;
}

/** Match every rule against the page once and return a lookup for the styles of an element. */
export function resolveStyles($: cheerio.CheerioAPI, elements: DomElement[], sheets: string[]): StylesOf {
  const matches = matchRules($, elements, parseRules(sheets));
  return (el) => {
    const inline = parseInlineStyle(el.attribs["style"] ?? "");
    const rules = matches.get(el) ?? [];
    const sameEverywhere = rules.every((rule) => !rule.active.includes(false));
    const first = cascade(rules, inline, 0);
    return SCREENS.map((_, screen) => (sameEverywhere || screen === 0 ? first : cascade(rules, inline, screen)));
  };
}

function cascade(rules: StyleRule[], inline: Declarations, screen: number): Style {
  const winners = new Map<string, StyleValue & { important: boolean; rule: StyleRule | null }>();
  for (const rule of rules) {
    if (rule.active[screen] !== true) continue;
    for (const [name, { value, important }] of rule.declarations) {
      const current = winners.get(name);
      if (current === undefined || current.rule === null || beats(rule, important, current.rule, current.important)) {
        winners.set(name, { value, important, rule, selector: rule.selector });
      }
    }
  }
  for (const [name, { value, important }] of inline) {
    if (important || !winners.get(name)?.important) winners.set(name, { value, important, rule: null, selector: null });
  }
  return winners;
}

function beats(rule: StyleRule, important: boolean, other: StyleRule, otherImportant: boolean): boolean {
  if (important !== otherImportant) return important;
  if (rule.layer !== other.layer) return rule.layer > other.layer !== important;
  if (rule.specificity !== other.specificity) return rule.specificity > other.specificity;
  return rule.order > other.order;
}

function matchRules($: cheerio.CheerioAPI, elements: DomElement[], rules: StyleRule[]): Map<DomElement, StyleRule[]> {
  const matches = new Map<DomElement, StyleRule[]>();
  if (rules.length === 0) return matches;
  const add = (el: DomElement, rule: StyleRule) => {
    const known = matches.get(el);
    if (known === undefined) matches.set(el, [rule]);
    else known.push(rule);
  };
  const index = indexElements(elements);
  const depths = new Map<unknown, number>();
  for (const el of elements) depths.set(el, (depths.get(el.parent) ?? 0) + 1);
  let budget = MATCH_BUDGET;
  /** Past the budget, a rule that may hide counts as matching: once per property and kind of element. */
  const assumed = new Set<string>();
  for (const rule of rules) {
    const { key, simple } = lastCompound(rule.selector);
    const candidates = index.get(key) ?? [];
    if (candidates.length === 0) continue;
    if (budget > 0) budget -= simple ? candidates.length : matchCost(rule.selector, candidates, depths, elements.length, budget);
    if (budget > 0) {
      for (const el of simple ? candidates : filterBySelector($, candidates, rule)) add(el, rule);
      continue;
    }
    const declarations = new Map([...rule.declarations].filter(([name, { value }]) => mayHide(name, value) && !assumed.has(`${key} ${name}`)));
    if (declarations.size === 0) continue;
    for (const name of declarations.keys()) assumed.add(`${key} ${name}`);
    for (const el of candidates) add(el, { ...rule, declarations });
  }
  return matches;
}

function filterBySelector($: cheerio.CheerioAPI, candidates: DomElement[], rule: StyleRule): DomElement[] {
  try {
    return $(candidates).filter(rule.selector).toArray();
  } catch {
    // Not valid CSS, or beyond what cheerio reads.
    return [];
  }
}

/** Upper bound for the elements a selector visits, stopping once it passes the budget. */
function matchCost(selector: string, candidates: DomElement[], depths: Map<unknown, number>, pageSize: number, budget: number): number {
  const walks = Math.min(4, selector.replace(/\s*[>+~,]\s*/g, ">").match(/\s/g)?.length ?? 0);
  const readsSiblings = /[+~]|:nth|:first|:last|:only/.test(selector);
  const readsPage = selector.includes(":has(");
  let cost = 0;
  for (const el of candidates) {
    const siblings = readsSiblings ? (el.parent?.children.length ?? 1) : 1;
    cost += (depths.get(el) ?? 1) ** walks * siblings * (readsPage ? pageSize : 1);
    if (cost > budget) break;
  }
  return cost;
}

const NAME = "(?:\\\\.|[\\w\\u0080-\\uffff-])+";
const COMPOUND = new RegExp(`^(${NAME}|\\*)?(?:([.#])(${NAME}))?`);

/** The element a selector is about, as a key of indexElements; `simple` when the key says it all. */
function lastCompound(selector: string): { key: string; simple: boolean } {
  let start = 0;
  scanCss(selector, (char, index) => {
    if (/[\s>+~]/.test(char)) start = index + 1;
  });
  const compound = selector.slice(start);
  const match = COMPOUND.exec(compound);
  const tag = match?.[1] === undefined || match[1] === "*" ? "" : match[1].toLowerCase();
  const name = match?.[3] === undefined ? "" : `${match[2]}${match[3].replace(/\\(.)/g, "$1")}`;
  return { key: `${tag}${name}` || "*", simple: start === 0 && match?.[0].length === selector.length };
}

/** Elements by "*", "tag", ".class", "tag.class", "#id" and "tag#id". */
function indexElements(elements: DomElement[]): Map<string, DomElement[]> {
  const index = new Map<string, DomElement[]>([["*", elements]]);
  for (const el of elements) {
    const names = new Set((el.attribs["class"] ?? "").split(/\s+/).filter(Boolean).map((name) => `.${name}`));
    if (el.attribs["id"]) names.add(`#${el.attribs["id"]}`);
    const tag = el.tagName.toLowerCase();
    for (const key of [tag, ...[...names].flatMap((name) => [name, `${tag}${name}`])]) {
      const known = index.get(key);
      if (known === undefined) index.set(key, [el]);
      else known.push(el);
    }
  }
  return index;
}
