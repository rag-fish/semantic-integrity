import type * as cheerio from "cheerio";
import { parseColor } from "./cssColor.js";
import { isPlainSelector, readSelector, type Selector } from "./cssSelector.js";
import { cleanCss, COMMENT, hasForeignSpace, scanCss, splitCss } from "./cssSyntax.js";
import { isElement, type DomElement } from "./dom.js";

/**
 * Which declarations apply to an element, for the injection scan only
 * (ADR-0007 section 2). Layers keep the simpler reading in cssHiding.ts.
 *
 * Covers the properties in PROPERTIES, full selectors, importance, layers,
 * specificity and order, on a few common screens. A rule that cannot be
 * evaluated (an unread pseudo-class, a container query, no work budget left)
 * may hide an element but never show one, so doubt leads to a scan. For the
 * same reason only plain selectors and values are trusted to undo a hiding
 * rule: browsers may drop an unusual one, so a style is tried with and without it.
 */

/** Width and height of the screens a style is tried on: phone, tablet, laptop, desktop. */
const SCREENS = [[390, 844], [820, 1180], [1440, 900], [1920, 1080]] as const;
/** Element tests, weighted by how far a selector may walk, before rules count as matching. */
const MATCH_BUDGET = 10_000_000;
/** The part of it that one rule may take. */
const RULE_BUDGET = 2_000_000;
/** Declarations compared, over all elements, before the rest of the elements count as hidden. */
const CASCADE_BUDGET = 5_000_000;
/** Declarations copied for elements with uncertain rules and a style of their own, before such elements count as hidden. */
const COPY_BUDGET = 2_000_000;
/** Characters that nested rules may repeat of their parents' selectors. */
const NESTING_BUDGET = 1_000_000;
/** Longer layer names, nested ones included, are not told apart. */
const MAX_LAYER = 500;
/** Longer values are left out, because reading them can take quadratic time. */
const MAX_VALUE = 1_000;
/** Longer nested selectors are read without their parents, longer media queries not at all. */
const MAX_PRELUDE = 2_000;
/** Uncertain rules with different declarations are also tried one by one. An element with more counts as hidden. */
const MAX_DOUBTS = 40;

interface Declaration {
  value: string;
  important: boolean;
}
/** By property. An unusual value is kept beside a plain one, under the name with DOUBT after it. */
type Declarations = Map<string, Declaration>;
const DOUBT = "?";

interface StyleRule {
  selector: Selector;
  /** The selector as written, for the report. */
  source: string;
  declarations: Declarations;
  /** Whether the rule applies, per screen. */
  active: readonly boolean[];
  approximate: boolean;
  layer: readonly number[];
  order: number;
  /** From a linked sheet, whose place among the <style> elements is not known. */
  isLinked: boolean;
}

/** The winning value of a property, and the selector it comes from (null: the style attribute). */
export interface StyleValue {
  value: string;
  selector: string | null;
  important: boolean;
}
export type Style = ReadonlyMap<string, StyleValue>;

/**
 * For every screen, the styles an element may have: first the one from rules
 * that surely apply, then those with uncertain ones.
 */
export type StylesOf = (el: DomElement) => readonly (readonly Style[])[];

export interface Styles {
  stylesOf: StylesOf;
  /** By name. */
  animations: ReadonlyMap<string, AnimationValues>;
  /** Fields whose placeholder a rule makes invisible. */
  placeholderHidden: ReadonlySet<DomElement>;
  /** A sheet asks for another one, which is not read. */
  hasImport: boolean;
}

/** The values in the first and in the last frame of an animation. */
export type AnimationValues = Readonly<Record<Frame, ReadonlyMap<string, string>>>;
type Frame = "first" | "last";

const ANIMATION = ["name", "duration", "delay", "fill-mode", "direction", "play-state", "iteration-count", "timeline"].map((name) => `animation-${name}`);

/** Property as written → the names it is kept under. */
const PROPERTIES: ReadonlyMap<string, readonly string[]> = new Map([
  ["animation", ANIMATION],
  ["-webkit-animation", ANIMATION],
  ["background", ["background-color", "background-image", "background-clip"]],
  ["-webkit-background-clip", ["background-clip"]],
  ["-webkit-text-fill-color", ["text-fill"]],
  ["-webkit-transform", ["transform"]],
  ["-webkit-clip-path", ["clip-path"]],
  ["-webkit-filter", ["filter"]],
  ["font", ["font-size"]],
  ["inset", ["top", "right", "bottom", "left"]],
  ["inset-inline", ["left", "right"]],
  ["inset-inline-start", ["left"]],
  ["inset-inline-end", ["right"]],
  ["inset-block-start", ["top"]],
  ["inset-block-end", ["bottom"]],
  ["margin", ["margin-top", "margin-right", "margin-left"]],
  ["margin-inline", ["margin-left", "margin-right"]],
  ["margin-inline-end", ["margin-right"]],
  ["margin-inline-start", ["margin-left"]],
  ["margin-block", ["margin-top"]],
  ["margin-block-start", ["margin-top"]],
  ["padding", ["padding-top", "padding-right", "padding-bottom", "padding-left"]],
  ["padding-inline", ["padding-left", "padding-right"]],
  ["padding-inline-start", ["padding-left"]],
  ["padding-inline-end", ["padding-right"]],
  ["padding-block", ["padding-top", "padding-bottom"]],
  ["padding-block-start", ["padding-top"]],
  ["padding-block-end", ["padding-bottom"]],
  ["overflow", ["overflow-x", "overflow-y"]],
  ["overflow-inline", ["overflow-x"]],
  ["overflow-block", ["overflow-y"]],
  ["inline-size", ["width"]],
  ["block-size", ["height"]],
  ["max-inline-size", ["max-width"]],
  ["max-block-size", ["max-height"]],
  ["min-inline-size", ["min-width"]],
  ["min-block-size", ["min-height"]],
  ["flex", ["flex-grow", "flex-basis"]],
  ["flex-flow", ["flex-direction"]],
  ["-webkit-text-stroke", ["text-stroke-width", "text-stroke-color"]],
  ["-webkit-text-stroke-width", ["text-stroke-width"]],
  ["-webkit-text-stroke-color", ["text-stroke-color"]],
  ["-webkit-flex", ["flex-grow", "flex-basis"]],
  ...[
    ...ANIMATION, "background-color", "background-image", "background-clip", "color", "display", "visibility", "content-visibility", "opacity",
    "font-size", "transform", "scale", "translate", "position", "left", "top", "right", "bottom", "zoom", "flex-direction", "text-indent", "margin-left", "margin-right", "margin-top", "clip", "clip-path",
    "padding-top", "padding-right", "padding-bottom", "padding-left", "float",
    "width", "height", "max-height", "max-width", "min-height", "min-width", "flex-grow", "flex-basis", "overflow-x", "overflow-y", "filter", "fill", "fill-opacity", "stroke", "text-shadow", "color-scheme",
  ].map((name): [string, string[]] => [name, [name]]),
]);
/** SVG attributes that work like a declaration any rule overrides. */
const PRESENTATION = ["display", "visibility", "opacity", "font-size", "fill", "fill-opacity", "stroke"];

/** Browsers accept these whatever the variable holds. */
const SUBSTITUTED = /\b(?:var\( ?--[^ ,)]+ ?[,)]|env\( ?[a-z])/;
const GLOBAL_KEYWORD = /^(?:inherit|initial|unset)$/;
// Every pattern here must read a text in one way only: the page can make it long.
const NUMBER = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?";
const ZERO = "[+-]?0+(?:\\.0+)?";
const UNIT = "(?:px|r?em|r?ex|r?ch|r?cap|r?ic|r?lh|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max)|cm|mm|q|in|pt|pc|%)";
const LENGTH = `(?:${NUMBER}${UNIT}|${ZERO})`;
/** Not below zero. */
const EXTENT = `(?:(?!-)${NUMBER}${UNIT}|${ZERO}${UNIT}?)`;
/** Of the ways to write a position, those that surely are one. */
const PLACE = `(?:left|center|right|${LENGTH})(?: (?:top|center|bottom|${LENGTH}))?`;
const ANGLE = `(?:${NUMBER}(?:deg|turn|rad|grad)|${ZERO})`;
const SHARE = `${NUMBER}%?`;
const TIME = "\\+?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?m?s";
const only = (pattern: string) => new RegExp(`^(?:${pattern})$`);
const list = (pattern: string) => only(`(?:${pattern})(?: ?, ?(?:${pattern}))*`);
const call = (names: string, argument: string, count = 1) => `(?:${names})\\( ?${Array.from({ length: count }, () => argument).join(" ?, ?")} ?\\)`;
const OFFSET = only(`auto|${LENGTH}`);
const SIZE = only(`auto|none|(?:min|max|fit)-content|${EXTENT}`);
const PADDING = only(EXTENT);
const OVERFLOW = only("visible|hidden|clip|scroll|auto|overlay");
const TRANSFORM = [
  call("translate[xyz]?", LENGTH), call("translate", LENGTH, 2), call("translate3d", LENGTH, 3), call("scale[xyz]?", SHARE), call("scale", SHARE, 2),
  call("scale3d", SHARE, 3), call("rotate[xyz]?|skew[xy]?", ANGLE), call("skew", ANGLE, 2), call("matrix", NUMBER, 6), call("matrix3d", NUMBER, 16), call("perspective", LENGTH),
].join("|");
const FONT = new RegExp(
  `^(?:(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]\\d{0,2}) )*((?:x{1,3}-)?(?:small|large)|medium|smaller|larger|${EXTENT})(?: ?/ ?(?:normal|(?!-)${NUMBER}${UNIT}?))? ` +
    `(?:[a-z_-][\\w-]*|"[^"]*"|'[^']*')(?:(?: ?, ?| )(?:[a-z_-][\\w-]*|"[^"]*"|'[^']*'))*$`,
);

/** Plain values, which every browser accepts. */
const PLAIN: Readonly<Record<string, RegExp>> = {
  display: only(
    "none|contents|block|inline|flow-root|(?:inline-)?(?:flex|grid|table)|inline-block|list-item|table-(?:row|cell|column|caption|row-group|header-group|footer-group|column-group)|-webkit-(?:inline-)?(?:box|flex)",
  ),
  visibility: only("visible|hidden|collapse"),
  "content-visibility": only("visible|hidden|auto"),
  opacity: only(SHARE),
  "font-size": only(`(?:x{1,3}-)?(?:small|large)|medium|smaller|larger|${EXTENT}`),
  transform: only(`none|(?:${TRANSFORM})(?: ?(?:${TRANSFORM}))*`),
  scale: only(`none|${SHARE}(?: ${SHARE}){0,2}`),
  translate: only(`none|${LENGTH}(?: ${LENGTH}){0,2}`),
  position: only("static|relative|absolute|fixed|sticky|-webkit-sticky"),
  left: OFFSET,
  top: OFFSET,
  right: OFFSET,
  bottom: OFFSET,
  zoom: only(`normal|${SHARE}`),
  "flex-direction": only("(?:row|column)(?:-reverse)?"),
  "margin-left": OFFSET,
  "margin-right": OFFSET,
  "margin-top": OFFSET,
  "padding-top": PADDING,
  "padding-right": PADDING,
  "padding-bottom": PADDING,
  "padding-left": PADDING,
  float: only("left|right|none|inline-start|inline-end"),
  "text-indent": only(LENGTH),
  width: SIZE,
  height: SIZE,
  "max-height": SIZE,
  "max-width": SIZE,
  "min-height": SIZE,
  "min-width": SIZE,
  "flex-basis": SIZE,
  "flex-grow": only(`(?!-)${NUMBER}`),
  "overflow-x": OVERFLOW,
  "overflow-y": OVERFLOW,
  filter: only(`none|${call("opacity|brightness|contrast|grayscale|invert|saturate|sepia", SHARE)}|${call("blur", LENGTH)}`),
  clip: only("auto"),
  "clip-path": only(`none|circle\\( ?${EXTENT}(?: at ${PLACE})? ?\\)|inset\\( ?${LENGTH}(?: ${LENGTH}){0,3} ?\\)`),
  "background-clip": only("border-box|padding-box|content-box|text"),
  "fill-opacity": only(SHARE),
  "text-stroke-width": only(`thin|medium|thick|${EXTENT}`),
  "color-scheme": only("normal|(?:only )?(?:light|dark)(?: only)?|light dark|dark light"),
  "animation-name": list("(?:--|-?[a-zA-Z_\\u0080-\\uffff])[\\w\\u0080-\\uffff-]*|\"[^\"]*\"|'[^']*'"),
  "animation-duration": list(TIME),
  "animation-delay": list(`-?${TIME}`),
  "animation-fill-mode": list("none|forwards|backwards|both"),
  "animation-direction": list("normal|reverse|alternate|alternate-reverse"),
  "animation-play-state": list("running|paused"),
  "animation-iteration-count": list("infinite|\\+?(?:\\d+(?:\\.\\d+)?|\\.\\d+)"),
};
const NEVER = /^(?!)/;

/** Declarations of a style attribute, relevant properties only. */
export function parseInlineStyle(css: string): Declarations {
  const declarations: Declarations = new Map();
  for (const source of splitCss(cleanCss(css), ";", true)) addDeclaration(declarations, source);
  return declarations;
}

const NO_DECLARATIONS: Declarations = new Map();

function presentationOf(el: DomElement): Declarations {
  if (!el.namespace?.endsWith("/svg")) return NO_DECLARATIONS;
  const declarations: Declarations = new Map();
  // Numbers may be separated by spaces, and moving text about is ordinary in a drawing.
  const written = el.attribs["transform"] ?? "";
  const transform = written.length > MAX_VALUE ? "" : written.replace(/translate\([^)]*\)/g, "").replace(/(\d|\.)\s+(?=[-+.\d])/g, "$1,");
  if (transform !== "") addDeclaration(declarations, `transform:${cleanCss(transform)}`);
  if (el.tagName === "svg" && [el.attribs["width"], el.attribs["height"]].some((size) => /^\s*0+(?:px|%)?\s*$/.test(size ?? ""))) {
    addDeclaration(declarations, "width:0");
    addDeclaration(declarations, "overflow:hidden");
  }
  for (const name of PRESENTATION) {
    const value = el.attribs[name];
    // A size without a unit is in pixels.
    if (value !== undefined && value.length <= MAX_VALUE) addDeclaration(declarations, `${name}:${cleanCss(value).replace(/^\s*([\d.]+)\s*$/, name === "font-size" ? "$1px" : "$1")}`);
  }
  return declarations;
}

/** The last valid one wins, unless it is less important. */
function addDeclaration(into: Declarations, source: string): void {
  const colon = source.indexOf(":");
  if (colon === -1 || colon > 100) return;
  const isSpace = new RegExp(`^[\\s${COMMENT}]+|[\\s${COMMENT}]+$`, "g");
  const property = source.slice(0, colon).replace(isSpace, "").toLowerCase();
  const names = PROPERTIES.get(property);
  if (names === undefined) return;
  const written = source.slice(colon + 1).replaceAll(COMMENT, " ").replace(/\s+/g, " ").trim();
  const important = / ?! ?important$/i.test(written);
  const value = important ? written.replace(/ ?! ?important$/i, "") : written;
  // Keyframe names are the only values here that heed the case.
  const whole = names.includes("animation-name") ? value : value.toLowerCase();
  if (whole === "" || whole.includes("!") || whole.length > MAX_VALUE) return;
  for (const name of names) {
    const plain = longhand(property, name, whole);
    const known = into.get(name);
    if (plain === null) {
      into.set(name + DOUBT, { value: whole, important });
    } else if (important || !known?.important) {
      into.set(name, { value: plain, important });
      if (important || !into.get(name + DOUBT)?.important) into.delete(name + DOUBT);
    }
  }
}

/** The value a declaration gives to a property; null for one that browsers may drop, or that is not read here. */
function longhand(property: string, name: string, value: string): string | null {
  if (property.endsWith("animation") && !GLOBAL_KEYWORD.test(value)) return animationPart(name, value) ?? (SUBSTITUTED.test(value) ? value : null);
  const isPlain = (part: string) => (PLAIN[name] ?? NEVER).test(part);
  if (SUBSTITUTED.test(value) || GLOBAL_KEYWORD.test(value)) return value;
  if (property.startsWith("animation-")) {
    if (!isPlain(value)) return null;
    return name === "animation-name" ? firstAnimations(value) : plainNumbers(firstAnimations(value));
  }
  if (property === "font") return plainNumbers(FONT.exec(value)?.[1] ?? null);
  if (property === "flex-flow") return /^(?:(?:row|column|wrap|nowrap)(?:-reverse)? ?){1,2}$/.test(value) ? (/(?:row|column)(?:-reverse)?/.exec(value)?.[0] ?? "row") : null;
  if (property === "flex") {
    const isBasis = name === "flex-basis";
    if (/^(?:none|auto)$/.test(value)) return isBasis ? "auto" : value === "none" ? "0" : "1";
    const [grow = "", ...others] = value.split(" ");
    if (!PLAIN["flex-grow"]?.test(grow) || others.length > 2 || !others.every((part) => /^[\d.]+$/.test(part) || SIZE.test(part))) return null;
    return plainNumbers(isBasis ? (others.find((part) => !/^[\d.]+$/.test(part)) ?? "0") : grow);
  }
  if (/^(?:inset|inset-inline|(?:margin|padding)(?:-(?:inline|block))?)$/.test(property)) {
    const sides = value.split(" ");
    if (sides.length > (property.includes("-") ? 2 : 4) || !sides.every(isPlain)) return null;
    const [first = "", second = first, third = first, fourth = second] = sides;
    if (property.includes("-")) return plainNumbers(/right$|bottom$/.test(name) ? second : first);
    return plainNumbers(name.endsWith("top") ? first : name.endsWith("right") ? second : name.endsWith("bottom") ? third : fourth);
  }
  if (property === "overflow") {
    const [x = "", y = x, ...others] = value.split(" ");
    return others.length === 0 && isPlain(x) && isPlain(y) ? (name === "overflow-x" ? x : y) : null;
  }
  if (property === "-webkit-text-stroke") {
    const words = splitWords(value);
    const width = words.find(isStrokeWidth);
    const color = words.find((word) => word === "currentcolor" || parseColor(word) !== null);
    if (words.length !== Number(width !== undefined) + Number(color !== undefined)) return null;
    return name === "text-stroke-width" ? plainNumbers(width ?? "0") : (color ?? "currentcolor");
  }
  if (name === "text-shadow") return value === "none" || splitCss(value, ",").every((shadow) => readShadow(shadow) !== null) ? value : null;
  if (property === "background") {
    if (!isBackground(value)) return null;
    return name === "background-clip" ? (/(?:^| )text(?: |$)/.test(value) ? "text" : "border-box") : value;
  }
  if (name === "background-image") return isBackground(value) ? value : null;
  if (name === "fill" || name === "stroke") return parseColor(value) !== null || /^(?:none|currentcolor|url\([^()]*\))$/.test(value) ? value : null;
  if (name === "text-fill" || name.endsWith("color")) return parseColor(value) !== null || value === "currentcolor" ? value : null;
  return isPlain(value) ? plainNumbers(value) : null;
}

const isStrokeWidth = (word: string) => PLAIN["text-stroke-width"]?.test(word) === true;

/** Words of a value, with functions kept whole. */
export function splitWords(value: string): string[] {
  return value.match(/[a-z-]+\([^()]*\)|\S+/g) ?? [];
}

/** Offsets and color of one text-shadow; null when it is not plainly valid. */
export function readShadow(shadow: string): { offsets: string[]; color: string } | null {
  const words = splitWords(shadow);
  const offsets = words.filter((word) => OFFSET.test(word) && word !== "auto");
  const [color = "currentcolor", ...others] = words.filter((word) => !offsets.includes(word));
  const isValid = others.length === 0 && (offsets.length === 2 || offsets.length === 3) && (color === "currentcolor" || parseColor(color) !== null);
  return isValid ? { offsets: offsets.map((offset) => plainNumbers(offset)), color } : null;
}

/** "+1e1px" → "10px", "-0" → "0". */
function plainNumbers(value: string): string;
function plainNumbers(value: string | null): string | null;
function plainNumbers(value: string | null): string | null {
  return value?.replace(NUMBERS, (number) => (/^\d+(?:\.\d+)?$/.test(number) ? number : String(Number(Number(number).toFixed(6))))) ?? null;
}
const NUMBERS = new RegExp(`(?<![\\w.#-])${NUMBER}`, "g");

/** Not a full check: every word must be one that a background can have. */
function isBackground(value: string): boolean {
  const words = value.replace(/ ?([,/]) ?/g, " $1 ").match(/[a-z-]+\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\S+/g) ?? [];
  const isWord = (word: string) =>
    parseColor(word) !== null || IMAGE.test(word) || BACKGROUND_WORD.test(word);
  return words.filter((word) => parseColor(word) !== null).length <= 1 && words.every(isWord);
}
const IMAGE = /^(?:url|image|image-set|-webkit-image-set|cross-fade|element|paint|(?:-webkit-|-moz-)?(?:repeating-)?(?:linear|radial|conic)-gradient)\(/;
const BACKGROUND_WORD = only(
  `none|left|right|top|bottom|center|cover|contain|auto|repeat(?:-x|-y)?|no-repeat|space|round|scroll|fixed|local|(?:border|padding|content)-box|text|[,/]|${LENGTH}`,
);

/** Of a longer list, only the first ones are read. */
const MAX_ANIMATIONS = 20;

function firstAnimations(value: string): string {
  const list = value.length < 2 * MAX_ANIMATIONS ? [] : splitCss(value, ",");
  return list.length > MAX_ANIMATIONS ? list.slice(0, MAX_ANIMATIONS).join(",") : value;
}

/** The shorthand is asked for each of its longhands in turn. */
let lastAnimations: { value: string; parts: ReadonlyMap<string, string>[] | null } = { value: "", parts: null };

/** One longhand of the animation shorthand, for each animation in the list. */
function animationPart(name: string, value: string): string | null {
  if (lastAnimations.value !== value) lastAnimations = { value, parts: readAnimations(value) };
  return lastAnimations.parts?.slice(0, MAX_ANIMATIONS).map((found) => found.get(name) ?? ANIMATION_DEFAULTS[name] ?? "auto").join(",") ?? null;
}

function readAnimations(value: string): ReadonlyMap<string, string>[] | null {
  const parts: ReadonlyMap<string, string>[] = [];
  /** Browsers accept any value with a variable in it, and calc() stands for a time. */
  const hasVariable = SUBSTITUTED.test(value);
  for (const source of splitCss(value, ",")) {
    const found = new Map<string, string>();
    const variables: string[] = [];
    for (const word of source.match(/[\w-]+\((?:[^()]|\([^()]*\))*\)|"[^"]*"|\S+/g) ?? []) {
      const lower = word.toLowerCase();
      const fits = (part: string) => !found.has(part) && (PLAIN[part] ?? NEVER).test(lower);
      if (/^(?:linear|ease(?:-in|-out|-in-out)?|step-(?:start|end)|(?:cubic-bezier|steps|linear)\(.*)$/.test(lower) && !found.has("easing")) found.set("easing", lower);
      else {
        const part = ["animation-duration", "animation-delay", "animation-iteration-count", "animation-direction", "animation-fill-mode", "animation-play-state"].find(fits);
        if (part !== undefined) found.set(part, lower);
        else if (hasVariable ? /^(?:var|env|calc)\(/.test(lower) : /^(?:calc|min|max|clamp)\([^()]*\dm?s\b/.test(lower)) variables.push(lower);
        else if (!found.has("animation-name") && PLAIN["animation-name"]?.test(word)) found.set("animation-name", word);
        else return null;
      }
    }
    // A variable stands for a time that is missing, unless it looks like an easing.
    for (const variable of variables) {
      const part = ["animation-duration", "animation-delay"].find((time) => !found.has(time));
      if (part !== undefined && !/eas|linear|bezier|step|curve|timing/.test(variable)) found.set(part, variable);
    }
    if (found.size === 0) return null;
    parts.push(found);
  }
  return parts;
}
/** What a longhand is when nothing sets it. */
export const ANIMATION_DEFAULTS: Readonly<Record<string, string>> = {
  "animation-name": "none",
  "animation-duration": "0s",
  "animation-delay": "0s",
  "animation-fill-mode": "none",
  "animation-direction": "normal",
  "animation-play-state": "running",
  "animation-iteration-count": "1",
  "animation-timeline": "auto",
};

/** Could the declaration help to hide text? An uncertain rule counts only as far as it could. */
export function mayHide(written: string, value: string): boolean {
  const name = written.replace(DOUBT, "");
  // Another animation or background can undo what kept the text visible.
  if (name.startsWith("animation")) return true;
  switch (name) {
    case "flex-direction":
    case "text-shadow":
    case "text-stroke-width":
    case "text-stroke-color":
    case "color-scheme":
    case "min-width":
    case "min-height":
    case "flex-grow":
    case "flex-basis":
    case "background-image":
    case "background-clip":
    case "left":
    case "fill":
    case "stroke":
    case "color":
    case "text-fill":
    case "background-color":
    case "margin-right":
    case "padding-top":
    case "padding-right":
    case "padding-bottom":
    case "padding-left":
    case "float":
      return true;
    case "display":
      return value === "none";
    case "visibility":
      return value === "hidden" || value === "collapse";
    case "content-visibility":
      return value === "hidden";
    case "overflow-x":
    case "overflow-y":
      return value !== "visible";
    case "opacity":
    case "fill-opacity":
      return Number.parseFloat(value) < (value.endsWith("%") ? 10 : 0.1);
    case "font-size":
      return Number.parseFloat(value) <= 1 || /^\d+%$/.test(value);
    case "position":
      return value === "absolute" || value === "fixed";
    case "width":
    case "height":
    case "max-height":
    case "max-width":
      return /^[01](?![\d.])/.test(value);
    case "bottom":
      return true;
    case "zoom":
      return Number.parseFloat(value) < (value.endsWith("%") ? 100 : 1);
    case "top":
    case "right":
    case "text-indent":
    case "margin-left":
    case "margin-top":
    case "translate":
      return /(?:^| )-/.test(value);
    case "filter":
      return value.includes("opacity");
    case "transform":
      return transformParts(value).some(([part, args]) =>
        part.startsWith("translate") ? args.includes("-") : /^rotate|3d$/.test(part) || (/^(?:scale|matrix)/.test(part) && /(?:^|[ ,])[+-]?(?:0(?:\.0\d*)?|\.0\d*)(?=[ ,%]|$)/.test(args)),
      );
    case "scale":
      return value.split(" ").some((factor) => Math.abs(Number.parseFloat(factor)) < (factor.endsWith("%") ? 10 : 0.1));
    case "clip":
    case "clip-path":
      return value !== "none" && value !== "auto";
    default:
      return false;
  }
}

/** Name and arguments of each function, up to an inner one. */
export function transformParts(transform: string): [name: string, args: string][] {
  return [...transform.matchAll(/(?<![a-z0-9])([a-z][a-z0-9]{0,15})\(([^()]*)/g)].map(([, name = "", args = ""]) => [name, args]);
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
  /** Inside @keyframes: the name, and which of the frames that matter this block is. */
  animation: { name: string; frames: Frame[] } | null;
}

const HTML_COMMENT = new RegExp(`^(?:[\\s${COMMENT}]|<!--|-->)+`);
const EVERY_SCREEN: readonly boolean[] = SCREENS.map(() => true);

class StyleSheets {
  readonly rules: StyleRule[] = [];
  readonly animations = new Map<string, Record<Frame, Map<string, string>>>();
  /** A sheet asks for another one, which is not read. */
  hasImport = false;
  /** Nothing but statements came before. */
  private canImport = true;
  private readonly standardAnimations = new Set<string>();
  /** Rules for placeholders, each with the selector of the field. */
  readonly placeholderRules: StyleRule[] = [];
  /** Cascade layers by first appearance; later ones win. */
  private readonly layers = new Map<string, number>();
  private readonly ranks = new Map<string, readonly number[]>();
  private readonly quirks: boolean;
  private isLinked = false;
  private isUnsure = false;
  /** After "@namespace", a selector may match no HTML element. */
  private hasNamespace = false;
  private nestingBudget = NESTING_BUDGET;
  /** False when it depends on the screen or on an unread condition. */
  private isLayerOrderKnown = true;

  constructor(sheets: readonly StyleSheet[], quirks: boolean) {
    this.quirks = quirks;
    for (const { css, media, isLinked, isUnsure = false } of sheets) {
      this.isLinked = isLinked === true;
      this.isUnsure = isUnsure;
      this.canImport = true;
      const { active, approximate } = evaluateMedia(media);
      this.hasNamespace = false;
      if (active.includes(true)) this.read(cleanCss(css), active, approximate || isUnsure);
    }
    if (this.isLayerOrderKnown) return;
    for (const rule of this.rules) {
      if (rule.layer.length === 1) continue;
      rule.declarations = hidingOnly(rule.declarations);
      rule.approximate = true;
    }
  }

  private read(css: string, active: readonly boolean[], approximate: boolean): void {
    const root: Block = { selector: null, declarations: new Map(), active, approximate, layer: "", skipped: false, animation: null };
    const open: Block[] = [root];
    let start = 0;
    let isAfterJunk = false;
    scanCss(css, (char, index) => {
      if (char !== "{" && char !== "}" && char !== ";") return;
      const block = open.at(-1) ?? root;
      // "<!--" and "-->" are ignored between rules, and only there.
      const written = css.slice(start, index);
      const source = open.length === 1 ? written.replace(HTML_COMMENT, "") : written;
      const isAtRule = /^\s*@/.test(source.slice(0, 100).replaceAll(COMMENT, " "));
      // Between rules, a stray ";" or "}" is part of the next selector and makes it invalid.
      if (open.length === 1 && (char === "}" || (char === ";" && !isAtRule))) return;
      start = index + 1;
      // Inside "@media", browsers differ on whether it takes the next rule with it.
      if (char === ";" && !isAtRule && block.selector === null) isAfterJunk = true;
      if (char === "{") {
        this.canImport = false;
        // What comes before a nested rule loses to it.
        this.flush(block);
        const inner = this.open(source, block);
        open.push(isAfterJunk ? { ...inner, approximate: true } : inner);
        isAfterJunk = false;
        return;
      }
      if (isAtRule) this.readStatement(source, block);
      else if (!block.skipped && block.selector !== null) addDeclaration(block.declarations, source);
      if (char === "}") {
        this.flush(block);
        open.pop();
      }
    });
    // Browsers close what a sheet leaves open.
    const last = open.at(-1);
    if (last !== undefined && last.selector !== null && !last.skipped) addDeclaration(last.declarations, css.slice(start));
    if (open.length === 1) this.readStatement(css.slice(start), root);
    for (const block of open.reverse()) this.flush(block);
  }

  /** "@layer a, b;" only sets the order. */
  private readStatement(source: string, block: Block): void {
    if (this.canImport && !this.isUnsure && /^\s*@import\s*(?:url\(|["'])/i.test(source.slice(0, 100).replaceAll(COMMENT, " "))) this.hasImport = true;
    // It takes its place in the order even if the sheet does not load.
    const start = source.slice(0, 2 * MAX_PRELUDE).replaceAll(COMMENT, " ").trimStart();
    if (this.canImport && /^@import\s*(?:url\([^)]*\)|"[^"]*"|'[^']*')\s*layer\b/i.test(start)) this.isLayerOrderKnown = false;
    if (/^@(?:namespace\b|[\w-]*\\)/i.test(start)) this.hasNamespace = true;
    if (/^@layer\b/i.test(start) && source.length > MAX_PRELUDE) this.isLayerOrderKnown = false;
    const names = /^\s*@layer\s+([^]*)$/i.exec(source.slice(0, MAX_PRELUDE).replaceAll(COMMENT, " "))?.[1];
    if (names === undefined || block.skipped) return;
    if (!names.split(",").every(isLayerName)) {
      this.isLayerOrderKnown = false;
      return;
    }
    for (const name of names.split(",")) this.registerLayer([block.layer, name.trim()].filter(Boolean).join("."), block);
  }

  private open(source: string, outer: Block): Block {
    const block: Block = { ...outer, declarations: new Map() };
    if (outer.skipped) return block;
    const prelude = source.trim();
    const [, atRule = "", condition = ""] = /^@([\w-]+)([^]*)$/.exec(prelude.replaceAll(COMMENT, " ").trim()) ?? [];
    if (outer.animation !== null) {
      const times = prelude.replaceAll(COMMENT, " ").toLowerCase().split(",").map((time) => time.trim());
      const frames: Frame[] = [];
      // One invalid time takes the whole frame with it.
      if (times.every((time) => /^(?:from|to|(?:\d\d?(?:\.\d+)?|100)%)$/.test(time))) {
        if (times.some((time) => /^(?:from|0%)$/.test(time))) frames.push("first");
        if (times.some((time) => /^(?:to|100%)$/.test(time))) frames.push("last");
      }
      return { ...block, selector: "", animation: { ...outer.animation, frames } };
    }
    if (atRule === "") {
      const selector = this.nest(prelude, outer.selector);
      return { ...block, ...selector, approximate: outer.approximate || selector.approximate || JOINING_COMMENT.test(prelude) };
    }
    const query = (result: MediaResult) => ({
      ...block,
      active: outer.active.map((on, screen) => on && result.active[screen] === true),
      approximate: outer.approximate || result.approximate,
    });
    switch (atRule.toLowerCase()) {
      case "media":
        return query(evaluateMedia(condition));
      case "container":
        // Which container it is, and whether there is one, is not evaluated.
        if (/\b(?:not|or)\b/i.test(condition)) return { ...block, approximate: true };
        if (/\(\s*(?:width|height|inline-size)\s*:/i.test(condition)) return { ...block, approximate: true };
        return { ...query(evaluateMedia(condition.replace(/^\s*(?!not\b)[\w-]+\s+(?=\()/i, "").replace(/inline-size/gi, "width"))), approximate: true };
      case "supports":
        if (UNSUPPORTED.test(condition.trim())) return { ...block, skipped: true };
        return { ...block, approximate: outer.approximate || !SUPPORTED.test(condition.trim()) };
      case "layer": {
        const layer = [outer.layer, condition.trim() || `(${this.layers.size})`].filter(Boolean).join(".");
        if (layer.length > MAX_LAYER || (condition.trim() !== "" && !isLayerName(condition))) {
          this.isLayerOrderKnown = false;
          return { ...block, approximate: true };
        }
        // It takes its place now, even if nothing in it matters here.
        this.registerLayer(layer, outer);
        return { ...block, layer };
      }
      case "scope":
        return { ...block, approximate: true };
      case "keyframes":
      case "-webkit-keyframes": {
        const name = condition.trim().replace(/["']/g, "");
        if (!outer.active.includes(true)) return { ...block, skipped: true };
        const isSure = !outer.approximate && !outer.active.includes(false);
        // Browsers prefer the standard form, wherever it stands.
        if (atRule.startsWith("-") && this.standardAnimations.has(name)) return { ...block, skipped: true };
        if (!atRule.startsWith("-") && isSure) this.standardAnimations.add(name);
        // An unsure sheet only adds what hides.
        if (this.isUnsure) {
          if (!this.animations.has(name)) this.animations.set(name, { first: new Map(), last: new Map() });
          return { ...block, animation: { name, frames: [] } };
        }
        // The last block of a name replaces the others. One that may not apply shows nothing.
        this.animations.set(name, { first: new Map(), last: new Map() });
        return { ...block, skipped: !isSure, animation: { name, frames: [] } };
      }
      default:
        return { ...block, skipped: true };
    }
  }

  private nest(prelude: string, parent: string | null): { selector: string; approximate: boolean } {
    const selector = prelude.replaceAll(COMMENT, "");
    if (parent === null) return { selector, approximate: false };
    if (parent.length + selector.length > MAX_PRELUDE) return { selector, approximate: true };
    const sources = splitCss(selector, ",");
    // Every "&" and every selector in the list repeats the parent.
    const added = (sources.length + selector.split("&").length) * parent.length;
    if (added > 2 * MAX_PRELUDE || added > this.nestingBudget) return { selector, approximate: true };
    this.nestingBudget -= added;
    const parts = sources.map((part) => (part.includes("&") ? part.replaceAll("&", () => `:is(${parent})`) : `:is(${parent}) ${part}`));
    return { selector: parts.join(","), approximate: false };
  }

  /** Turn the declarations read so far into rules. Their order is the order in the sheet. */
  private flush(block: Block): void {
    const { declarations } = block;
    if (block.skipped || block.selector === null || declarations.size === 0) return;
    block.declarations = new Map();
    if (block.animation !== null) {
      const known = this.animations.get(block.animation.name);
      for (const frame of block.animation.frames) {
        // Browsers ignore !important here.
        for (const [name, { value, important }] of declarations) {
          if (important || known === undefined) continue;
          // An unsure sheet may only take the place of a known value with one that surely hides.
          if (this.isUnsure && !(known[frame].has(name) ? /^(?:opacity|visibility|display)$/.test(name) && mayHide(name, value) : canOnlyHide(name, value))) continue;
          const property = name.replace(DOUBT, "");
          if (property === name) known[frame].set(name, value);
          else known[frame].delete(property);
        }
      }
      return;
    }
    const sources = splitCss(block.selector, ",");
    const selectors = sources.map((source) => readSelector(source, this.quirks));
    // One invalid selector takes the whole rule with it.
    if (selectors.includes("invalid")) return;
    if (sources.some((source) => PLACEHOLDER.test(source))) {
      for (const source of sources.filter((written) => PLACEHOLDER.test(written))) {
        const field = atLoad(source.replace(PLACEHOLDER, ""));
        const selector = readSelector(/[\w\])*-]$/.test(field) ? field : `${field}*`, this.quirks);
        if (typeof selector === "string" || selector.never) continue;
        const approximate = !isPlainSelector(field) || this.hasNamespace || block.approximate || selector.approximate || this.isUnsure;
        if (approximate && !isInvisible(declarations)) continue;
        this.placeholderRules.push({
          selector, source, declarations: approximate ? HIDDEN : declarations, active: block.active, approximate, layer: this.layerRank(block.layer), order: this.placeholderRules.length, isLinked: this.isLinked,
        });
      }
    }
    const isTrusted = sources.every(isPlainSelector);
    const layer = this.layerRank(block.layer);
    for (const [index, selector] of selectors.entries()) {
      if (typeof selector === "string" || selector.never) continue;
      const approximate = !isTrusted || this.hasNamespace || block.approximate || selector.approximate;
      const kept = approximate ? hidingOnly(declarations, this.isUnsure) : declarations;
      if (kept.size === 0) continue;
      this.rules.push({ selector, source: sources[index] ?? "", declarations: kept, active: block.active, approximate, layer, order: this.rules.length, isLinked: this.isLinked });
    }
  }

  private registerLayer(name: string, { active, approximate }: Block): void {
    // Browsers do not see a layer in a block that does not apply.
    if (!active.includes(true) || name.length > MAX_LAYER) return;
    if (!this.layers.has(name) && (approximate || active.includes(false))) this.isLayerOrderKnown = false;
    this.layerRank(name);
  }

  /** Compared from the left; a layer's own rules win over its sublayers, and unlayered rules over all. */
  private layerRank(name: string): readonly number[] {
    const found = this.ranks.get(name);
    if (found !== undefined) return found;
    const rank: number[] = [];
    const names = name === "" ? [] : name.split(".").slice(0, 20);
    for (let length = 1; length <= names.length; length += 1) {
      const path = names.slice(0, length).join(".");
      const known = this.layers.get(path) ?? this.layers.size;
      this.layers.set(path, known);
      rank.push(known);
    }
    rank.push(Number.POSITIVE_INFINITY);
    this.ranks.set(name, rank);
    return rank;
  }
}

/** Names beside a comment stay two names. */
const JOINING_COMMENT = new RegExp(`(?:\\\\[^]|[^\\s,>+~{}${COMMENT}])${COMMENT}+[^\\s,>+~{}${COMMENT}]`);
/** Browsers drop a block with another name, or this tool cannot tell. */
function isLayerName(name: string): boolean {
  return name.trim().split(".").every((part) => /^-?[a-z_][\w-]*$/i.test(part) && !/^(?:initial|inherit|unset|revert|revert-layer|default)$/i.test(part));
}

/** Features every current browser has; a show rule under another condition is not trusted. */
const FEATURE = "\\(\\s*(?:display\\s*:\\s*(?:grid|flex|contents|flow-root)|position\\s*:\\s*sticky|gap\\s*:\\s*\\d+(?:px|r?em)|aspect-ratio\\s*:\\s*[1-9]\\d*(?:\\s*/\\s*[1-9]\\d*)?|object-fit\\s*:\\s*cover)\\s*\\)";
const SUPPORTED = new RegExp(`^${FEATURE}$`, "i");
/** For browsers that nobody uses any more. */
const UNSUPPORTED = new RegExp(`^(?:not\\s*${FEATURE}|\\(\\s*-ms-[^()]*\\))$`, "i");

/** Stands for whatever hides a placeholder in an uncertain rule. */
const HIDDEN: Declarations = new Map([["display", { value: "none", important: true }]]);
/** The states a field can have when the page has loaded, in terms of attributes. */
function atLoad(selector: string): string {
  return selector
    .replace(/:not\(\s*:placeholder-shown\s*\)/gi, '[value]:not([value=""])')
    .replace(/:focus-within(?![\w-])/gi, ":has([autofocus])")
    .replace(/:focus(?:-visible)?(?![\w-])/gi, "[autofocus]")
    .replace(/:disabled(?![\w-])/gi, ":is([disabled], fieldset[disabled] *)");
}

const PLACEHOLDER = /::?(?:[a-z-]{1,20}input-)?placeholder$/i;

/** Does a placeholder with these declarations vanish on a white field? */
function isInvisible(declarations: ReadonlyMap<string, { value: string }>): boolean {
  return [...declarations].some(([name, { value }]) => {
    if (name !== "color" && name !== "text-fill") return HIDES_PLACEHOLDER.test(name) && mayHide(name, value) && !/^\d{2,}(?:\.\d+)?%$/.test(value);
    const color = parseColor(value);
    return color !== null && (color[3] < 0.1 || Math.min(color[0], color[1], color[2]) > 240);
  });
}
const HIDES_PLACEHOLDER = /^(?:display|visibility|opacity|font-size|filter|transform|scale|zoom|translate|text-indent|clip-path|(?:max-)?(?:width|height))\??$/;

/** Every selector in a list shares the declarations. */
const hidingParts = new WeakMap<Declarations, Declarations>();

/** One color says nothing without the others: an unsure sheet leaves the background unknown instead. */
const INK = /^(?:color|fill|stroke|text-(?!indent)|background-)/;

function canOnlyHide(name: string, value: string): boolean {
  if (INK.test(name)) return /^(?:color|text-fill)/.test(name) && (parseColor(value)?.[3] ?? 1) < 0.1;
  return name.startsWith("display") || mayHide(name, value);
}

function hidingOnly(declarations: Declarations, isUnsure = false): Declarations {
  let hiding = hidingParts.get(declarations);
  if (hiding === undefined) {
    // Any display can give an inline element a size, which the rest may take away.
    hiding = new Map([...declarations].filter(([name, { value }]) => isUnsure ? canOnlyHide(name, value) : name.startsWith("display") || mayHide(name, value)));
    hidingParts.set(declarations, hiding);
  }
  return hiding;
}

interface MediaResult {
  /** Whether the query holds, per screen. */
  active: readonly boolean[];
  /** Part of it is unknown. */
  approximate: boolean;
}

/** Can a media query hold on any of the screens? */
export function canApply(media: string): boolean {
  return evaluateMedia(media).active.includes(true);
}

function evaluateMedia(source: string): MediaResult {
  if (source.trim() === "") return { active: EVERY_SCREEN, approximate: false };
  if (source.length > MAX_PRELUDE) return { active: EVERY_SCREEN, approximate: true };
  let approximate = false;
  const queries = cleanCss(source).replaceAll(COMMENT, " ").toLowerCase().split(",").map((query) => query.replace(/\s+/g, " ").trim());
  const active = SCREENS.map(([width, height]) =>
    queries.some((query) => {
      const [, prefix, rest = ""] = /^(?:(not|only) (?!\())?(.*)$/.exec(query) ?? [];
      const choice = readChoice(query, width, height);
      if (choice !== undefined) {
        if (choice === null) approximate = true;
        return choice ?? true;
      }
      const parts = rest.split(" and ").map((part, index) => mediaFeature(part.trim(), index === 0, width, height));
      // Browsers read a query with a mistake as "never".
      if (parts.includes("invalid")) return false;
      if (parts.includes(null)) approximate = true;
      const holds = parts.every((part) => part ?? prefix !== "not");
      return holds !== (prefix === "not");
    }),
  );
  return { active, approximate };
}

/** "not (…)" and "(…) or (…)"; null when unknown, undefined for any other query. */
function readChoice(query: string, width: number, height: number): boolean | null | undefined {
  const isNot = /^not \((?!.*\) (?:and|or) )/.test(query);
  const isOr = /^\(.*\) or \(/.test(query) && !query.includes(" and ");
  if (!isNot && !isOr) return undefined;
  const features: (boolean | "invalid" | null)[] = query.replace(/^not /, "").split(" or ").map((part) => (/^\(.*\)$/.test(part) ? mediaFeature(part, false, width, height) : null));
  if (isNot) return typeof features[0] === "boolean" ? !features[0] : features[0] === "invalid" ? false : null;
  if (features.includes(null) || features.includes("invalid")) return null;
  return features.includes(true);
}

const SIZE_IN_QUERY = "(\\d+(?:\\.\\d+)?|\\.\\d+)(px|r?em)?";
const LIMIT = new RegExp(`^(min|max)-(?:device-)?(width|height) ?: ?${SIZE_IN_QUERY}$`);
const EXACT = new RegExp(`^(?:device-)?(width|height) ?: ?${SIZE_IN_QUERY}$`);
const RANGE = new RegExp(`^(?:${SIZE_IN_QUERY} ?(<=?|>=?) ?)?(width|height)(?: ?(<=?|>=?) ?${SIZE_IN_QUERY})?$`);
const ASPECT_RATIO = /^(?:(min|max)-)?(?:device-)?aspect-ratio ?: ?(\d+(?:\.\d+)?|\.\d+)(?: ?\/ ?(\d+(?:\.\d+)?|\.\d+))?$/;
/** Features with the values that a visitor's browser has, then its other valid values. */
const FEATURES: Readonly<Record<string, readonly [RegExp, RegExp]>> = {
  "prefers-color-scheme": [/^light$/, /^dark$/],
  "prefers-reduced-motion": [/^no-preference$/, /^(?:reduce|)$/],
  "prefers-reduced-data": [/^no-preference$/, /^(?:reduce|)$/],
  "prefers-reduced-transparency": [/^no-preference$/, /^(?:reduce|)$/],
  "prefers-contrast": [/^no-preference$/, /^(?:more|less|custom|)$/],
  hover: [/^(?:hover|)$/, /^none$/],
  "any-hover": [/^(?:hover|)$/, /^none$/],
  pointer: [/^(?:fine|)$/, /^(?:none|coarse)$/],
  "any-pointer": [/^(?:fine|)$/, /^(?:none|coarse)$/],
  "display-mode": [/^browser$/, /^(?:fullscreen|standalone|minimal-ui|picture-in-picture|window-controls-overlay)$/],
  "forced-colors": [/^none$/, /^(?:active|)$/],
  "inverted-colors": [/^none$/, /^(?:inverted|)$/],
  scripting: [/^(?:enabled|)$/, /^(?:none|initial-only)$/],
};

/** One part of a media query; null when unknown. */
function mediaFeature(part: string, isFirst: boolean, width: number, height: number): boolean | "invalid" | null {
  // A media type can only come first.
  if (/^[a-z-]*$/.test(part)) return !isFirst || part === "" ? "invalid" : part === "all" || part === "screen";
  const feature = /^\( ?([^()]*?) ?\)$/.exec(part)?.[1];
  if (feature === undefined) return null;
  // Only Internet Explorer reads these: "(-ms-high-contrast: none)" and "(min-width: 0\\0)".
  if (/^(?:min-|max-)?-ms-|^(?:min|max)-(?:width|height) ?: ?[\w.]*[\\\ufffd]/.test(feature)) return "invalid";
  const limit = LIMIT.exec(feature);
  if (limit) {
    const size = limit[2] === "width" ? width : height;
    const value = toPixels(limit[3], limit[4]);
    if (value === null) return "invalid";
    return limit[1] === "min" ? size >= value : size <= value;
  }
  const exact = EXACT.exec(feature);
  // Hardly any window has exactly the size of a screen.
  if (exact) return toPixels(exact[2], exact[3]) === null ? "invalid" : toPixels(exact[2], exact[3]) === (exact[1] === "width" ? width : height) ? null : false;
  const range = RANGE.exec(feature);
  if (range) {
    const size = range[4] === "width" ? width : height;
    const [low, high] = [toPixels(range[1] ?? "0", range[2]), toPixels(range[6] ?? "0", range[7])];
    if (low === null || high === null || (range[3] && range[5] && range[3][0] !== range[5][0])) return "invalid";
    const before = range[3] === undefined || compare(low, range[3], size);
    return before && (range[5] === undefined || compare(size, range[5], high));
  }
  if (/^orientation ?: ?(?:portrait|landscape)$/.test(feature)) return feature.endsWith("portrait") === height >= width;
  const ratio = ASPECT_RATIO.exec(feature);
  if (ratio) {
    // Hardly any window has exactly the shape of a screen.
    if (ratio[1] === undefined) return null;
    const [actual, wanted] = [width / height, Number(ratio[2]) / Number(ratio[3] ?? 1)];
    if (Number.isNaN(wanted)) return null;
    return actual === wanted ? null : ratio[1] === "min" ? actual > wanted : actual < wanted;
  }
  const [name = "", value = ""] = feature.split(/ ?: ?/);
  // The name is the page's: it can be "constructor".
  const [holds, others] = Object.hasOwn(FEATURES, name) ? (FEATURES[name] ?? []) : [];
  return holds?.test(value) ? true : others?.test(value) ? false : null;
}

/** Null for a length without a unit, which only 0 may be. */
function toPixels(value: string | undefined, unit: string | undefined): number | null {
  if (unit === undefined && Number(value) !== 0) return null;
  return Number(value) * (unit === "em" || unit === "rem" ? 16 : 1);
}

function compare(left: number, operator: string, right: number): boolean {
  if (operator === "<") return left < right;
  if (operator === "<=") return left <= right;
  return operator === ">" ? left > right : left >= right;
}

/** CSS with the condition it applies under, "" for always. */
export interface StyleSheet {
  css: string;
  media: string;
  isLinked?: boolean;
  /** Browsers may not apply it: it can hide text but not show it. */
  isUnsure?: boolean;
}

/** Match every rule against the page once and return a lookup for the styles of an element. */
export function resolveStyles($: cheerio.CheerioAPI, elements: DomElement[], sheets: readonly StyleSheet[]): Styles {
  // parse5 records whether the page lacks a modern doctype; class and id names then ignore case.
  const quirks = $.root()[0]?.["x-mode"] === "quirks";
  const { rules, animations, placeholderRules, hasImport } = new StyleSheets(sheets, quirks);
  const matches = matchRules($, elements, rules, quirks);
  const known = new Map<string, readonly (readonly Style[])[]>();
  let budget = CASCADE_BUDGET;
  let copyBudget = COPY_BUDGET;
  const stylesOf: StylesOf = (el) => {
    const matched = matches.get(el) ?? [];
    const css = el.attribs["style"] ?? "";
    // Many elements share their rules, and hostile ones differ only in their own style.
    const rulesKey = matched.map((rule) => rule.order).join();
    let byRules = known.get(rulesKey);
    if (byRules === undefined) {
      byRules = budget > 0 ? variants(matched) : SCREENS.map(() => HIDDEN_STYLES);
      let styles = 0;
      for (const distinct of new Set(byRules)) styles += distinct.length;
      budget -= matched.reduce((sum, { declarations }) => sum + declarations.size, 0) * styles;
      known.set(rulesKey, byRules);
    }
    const hints = presentationOf(el);
    if (css === "" && hints.size === 0) return byRules;
    const key = css.length > 200 || hints.size > 0 ? null : `${rulesKey} ${css}`;
    let styles = key === null ? undefined : known.get(key);
    if (styles === undefined) {
      const copied = copyCost(byRules);
      copyBudget -= copied;
      const inline = parseInlineStyle(css);
      styles = copied > 0 && copyBudget < 0 ? SCREENS.map(() => HIDDEN_STYLES) : eachDistinct(byRules, (style) => withOwn(style, inline, hints));
    }
    if (key !== null) known.set(key, styles);
    return styles;
  };
  const placeholderHidden = fieldsWithoutPlaceholder(placeholderRules.length === 0 ? new Map() : matchRules($, elements, placeholderRules, quirks));
  return { stylesOf, animations, placeholderHidden, hasImport };
}

/** Fields whose placeholder cannot be seen on any screen. */
function fieldsWithoutPlaceholder(matches: ReadonlyMap<DomElement, StyleRule[]>): Set<DomElement> {
  const known = new Map<string, boolean>();
  const fields = new Set<DomElement>();
  let budget = CASCADE_BUDGET;
  for (const [el, matched] of matches) {
    if (el.attribs["placeholder"] === undefined) continue;
    const key = matched.map((rule) => rule.order).join();
    let isHidden = known.get(key);
    if (isHidden === undefined) {
      budget -= matched.reduce((sum, { declarations }) => sum + declarations.size, 0) * SCREENS.length;
      isHidden = budget < 0 || variants(matched).every((styles) => styles.some(isInvisible));
      known.set(key, isHidden);
    }
    if (isHidden) fields.add(el);
  }
  return fields;
}

/** Declarations to copy for one more element with these uncertain styles; 0 when there is only one style. */
function copyCost(screens: readonly (readonly Style[])[]): number {
  let cost = 0;
  for (const styles of new Set(screens)) if (styles.length > 1) for (const style of styles) cost += style.size;
  return cost;
}

/** Screens that share their styles keep sharing them. */
function eachDistinct(screens: readonly (readonly Style[])[], change: (style: Style) => Style[]): readonly (readonly Style[])[] {
  const changed = new Map<readonly Style[], readonly Style[]>();
  return screens.map((styles) => {
    const result = changed.get(styles) ?? styles.flatMap(change);
    changed.set(styles, result);
    return result;
  });
}

/** With the element's own declarations: unusual values once only where there is no other, and once at their place. */
function withOwn(style: Style, inline: Declarations, hints: Declarations): Style[] {
  const build = (withDoubt: boolean): Style => {
    const winners = new Map(style);
    for (const own of [hints, inline]) {
      for (const [written, { value, important }] of own) {
        const isDoubtful = written.endsWith(DOUBT);
        const name = isDoubtful ? written.slice(0, -1) : written;
        const current = winners.get(name);
        const wins = current === undefined || (own === inline && (important || !current.important) && (withDoubt || !isDoubtful));
        if (wins) winners.set(name, { value, important, selector: null });
      }
    }
    return winners;
  };
  const hasDoubt = [...inline.keys()].some((name) => name.endsWith(DOUBT));
  return hasDoubt ? [build(false), build(true)] : [build(false)];
}

function variants(matched: StyleRule[]): readonly (readonly Style[])[] {
  const onScreen = (screen: number): readonly Style[] => {
    const active = matched.filter((rule) => rule.active[screen] === true);
    const sure = active.filter((rule) => !rule.approximate);
    const styles = [cascade(sure)];
    if (sure.some((rule) => rule.isLinked) && sure.some((rule) => !rule.isLinked)) styles.push(cascade(sure.map(asFirst)));
    if (sure.some(({ declarations }) => [...declarations.keys()].some((name) => name.endsWith(DOUBT)))) styles.push(cascade(sure, { withDoubt: true }));
    if (sure.length === active.length) return styles;
    const doubts = active.filter((rule) => rule.approximate);
    const single = new Map(doubts.map((rule) => [doubtKey(rule.declarations), rule]));
    if (single.size > MAX_DOUBTS) return [...styles, hiddenBy(doubts[0]?.source ?? "")];
    return [...styles, cascade(active), ...(single.size === 1 ? [] : [...single.values()].map((rule) => cascade([...sure, rule])))];
  };
  const first = onScreen(0);
  const sameEverywhere = matched.every((rule) => !rule.active.includes(false));
  return SCREENS.map((_, screen) => (sameEverywhere || screen === 0 ? first : onScreen(screen)));
}

function doubtKey(declarations: Declarations): string {
  return [...declarations].map(([name, { value, important }]) => `${name}:${value}${important ? "!" : ""}`).join(";");
}

function hiddenBy(selector: string | null): Style {
  return new Map([["display", { value: "none", important: true, selector }]]);
}
const HIDDEN_STYLES: readonly Style[] = [hiddenBy(null)];

/** A linked sheet read as if it came before every <style>. */
function asFirst(rule: StyleRule): StyleRule {
  return rule.isLinked ? { ...rule, order: rule.order - Number.MAX_SAFE_INTEGER / 2 } : rule;
}

interface CascadeOptions {
  /** Take unusual values at their place, not only where there is no other. */
  withDoubt?: boolean;
}

function cascade(rules: StyleRule[], { withDoubt = false }: CascadeOptions = {}): Style {
  const winners = new Map<string, StyleValue & { rule: StyleRule; isDoubtful: boolean }>();
  for (const rule of rules) {
    for (const [written, { value, important }] of rule.declarations) {
      const isDoubtful = written.endsWith(DOUBT);
      const name = isDoubtful ? written.slice(0, -1) : written;
      const current = winners.get(name);
      const wins =
        current === undefined ||
        (!withDoubt && isDoubtful !== current.isDoubtful
          ? current.isDoubtful
          : rule === current.rule
            ? isDoubtful && (important || !current.important)
            : beats(rule, important, current.rule, current.important));
      if (wins) winners.set(name, { value, important, rule, isDoubtful, selector: rule.source });
    }
  }
  return winners;
}

function beats(rule: StyleRule, important: boolean, other: StyleRule, otherImportant: boolean): boolean {
  if (important !== otherImportant) return important;
  const layers = compareRanks(rule.layer, other.layer);
  // Importance turns the order of layers around.
  if (layers !== 0) return layers > 0 !== important;
  if (rule.selector.specificity !== other.selector.specificity) return rule.selector.specificity > other.selector.specificity;
  return rule.order > other.order;
}

function compareRanks(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const [a = 0, b = 0] = [left[index], right[index]];
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
}

function matchRules($: cheerio.CheerioAPI, elements: DomElement[], rules: StyleRule[], quirks: boolean): Map<DomElement, StyleRule[]> {
  const matches = new Map<DomElement, StyleRule[]>();
  if (rules.length === 0) return matches;
  const add = (el: DomElement, rule: StyleRule) => {
    const known = matches.get(el);
    if (known === undefined) matches.set(el, [rule]);
    else known.push(rule);
  };
  const index = indexElements(elements, quirks);
  // cheerio splits class names at spaces that browsers take for letters.
  const isMisread = elements.some((el) => hasForeignSpace(`${el.attribs["class"] ?? ""}${el.attribs["id"] ?? ""}`));
  const page = pageSizeOf(elements);
  let budget = MATCH_BUDGET;
  /** Values that counted as matching without a test, by property and kind of element. */
  const assumed = new Map<string, Set<string>>();
  for (const rule of rules) {
    const { key, outerKeys, simple, parts, customOnly } = rule.selector;
    const known = index.get(key) ?? [];
    const candidates = customOnly ? known.filter((el) => el.tagName.includes("-")) : known;
    if (candidates.length === 0 || !outerKeys.every((outer) => index.has(outer))) continue;
    const limit = Math.min(budget, RULE_BUDGET);
    const { matched, cost } = limit <= 0 ? { matched: null, cost: 0 } : simple ? { matched: candidates, cost: candidates.length } : matchSelector($, parts, candidates, page, limit);
    // One expensive rule must not use up the budget of the others.
    budget -= matched === null ? cost + candidates.length : cost;
    if (matched !== null && !(isMisread && !simple)) {
      for (const el of matched) add(el, rule);
      continue;
    }
    // Not evaluated: it may hide every candidate. A few rules per property are enough to tell.
    const declarations: Declarations = new Map();
    for (const [name, declaration] of hidingOnly(rule.declarations)) {
      const values = assumed.get(`${key} ${name}`) ?? new Set<string>();
      if (values.has(declaration.value) || values.size > MAX_DOUBTS) continue;
      assumed.set(`${key} ${name}`, values.add(declaration.value));
      if (values.size > MAX_DOUBTS) declarations.set("display", { value: "none", important: true });
      else declarations.set(name, declaration);
    }
    if (declarations.size > 0) for (const el of candidates) add(el, { ...rule, declarations, approximate: true });
  }
  return matches;
}

/** Null when cheerio cannot read the selector. */
function filterBySelector($: cheerio.CheerioAPI, candidates: readonly DomElement[], selector: string): DomElement[] | null {
  try {
    return $([...candidates]).filter(selector).toArray();
  } catch {
    return null;
  }
}

/**
 * The candidates that match a selector; null when it takes more than `limit`
 * element tests or cannot be read. `cost` is for the tests that ran. cheerio tries every way to pick the elements
 * between the ends of "a b c d", which grows exponentially. This tests each
 * compound once per element: from the right for the elements that could take
 * part, then from the left for those that really do.
 */
function matchSelector($: cheerio.CheerioAPI, parts: readonly string[], candidates: DomElement[], page: PageSize, limit: number): { matched: DomElement[] | null; cost: number } {
  let cost = 0;
  /** From right to left, the elements that pass each compound, among those that the next one can reach. */
  const levels: { combinator: string; passed: DomElement[] }[] = [];
  let reached = candidates;
  for (let index = parts.length - 1; index >= 0; index -= 2) {
    const compound = parts[index] ?? "*";
    const next = compound === "*" ? reached.length * COUNT_COST : matchCost(compound, reached, page, limit - cost);
    if (cost + next > limit) return { matched: null, cost };
    cost += next;
    const passed = compound === "*" ? reached : filterBySelector($, reached, compound);
    if (passed === null || passed.length === 0) return { matched: passed, cost };
    const combinator = index > 0 ? (parts[index - 1] ?? " ").trim() : "";
    levels.push({ combinator, passed });
    if (index === 0) break;
    reached = reachable(passed, combinator, page);
    // The way there, and the way back at most.
    cost += (passed.length + reached.length) * STEP_COST;
    if (cost > limit) return { matched: null, cost };
  }
  let matched = levels.pop()?.passed ?? [];
  for (const { combinator, passed } of levels.reverse()) {
    const follows = followers(new Set(matched), combinator, page);
    matched = passed.filter(follows);
  }
  return { matched, cost };
}

/** The elements that a combinator leads to from any of these, to the left. */
function reachable(elements: DomElement[], combinator: string, page: PageSize): DomElement[] {
  const reached = new Set<DomElement>();
  for (const el of elements) {
    // What lies beyond an element that is known already is known, too.
    for (let next = stepLeft(el, combinator, page); next !== null && !reached.has(next); next = combinator === "" || combinator === "~" ? stepLeft(next, combinator, page) : null) reached.add(next);
  }
  return [...reached];
}

/** Tells whether a combinator leads from an element to one of `targets`. */
function followers(targets: ReadonlySet<DomElement>, combinator: string, page: PageSize): (el: DomElement) => boolean {
  if (combinator === ">" || combinator === "+") {
    return (el) => {
      const next = stepLeft(el, combinator, page);
      return next !== null && targets.has(next);
    };
  }
  /** Whether a target lies to the left of the element. */
  const known = new Map<DomElement, boolean>();
  return (el) => {
    const passed: DomElement[] = [];
    let result = false;
    for (let at: DomElement | null = el; at !== null; ) {
      const answer = known.get(at);
      if (answer !== undefined) {
        result = answer;
        break;
      }
      passed.push(at);
      at = stepLeft(at, combinator, page);
      if (at !== null && targets.has(at)) {
        result = true;
        break;
      }
    }
    for (const at of passed) known.set(at, result);
    return result;
  };
}

/** The parent, or for "+" and "~" the element before. */
function stepLeft(el: DomElement, combinator: string, page: PageSize): DomElement | null {
  if (combinator === "" || combinator === ">") return el.parent !== null && isElement(el.parent) ? el.parent : null;
  return page.before.get(el) ?? null;
}

/** Where an element stands: how far a selector may walk from it. */
interface Place {
  /** Elements around it, itself included. */
  depth: number;
  /** Children of its parent. */
  siblings: number;
  /** The most siblings that it or an element around it has, and the sum over them. */
  mostSiblings: number;
  allSiblings: number;
}

function placesOf(elements: DomElement[]): Map<unknown, Place> {
  const places = new Map<unknown, Place>();
  /** Elements in equal places share one object. */
  const known = new Map<string, Place>();
  for (const el of elements) {
    const outer = places.get(el.parent);
    const siblings = el.parent?.children.length ?? 1;
    const place = {
      depth: (outer?.depth ?? 0) + 1,
      siblings,
      mostSiblings: Math.max(siblings, outer?.mostSiblings ?? 1),
      allSiblings: siblings + (outer?.allSiblings ?? 0),
    };
    const key = Object.values(place).join(" ");
    places.set(el, known.get(key) ?? place);
    if (!known.has(key)) known.set(key, place);
  }
  return places;
}

interface PageSize {
  elements: number;
  places: Map<unknown, Place>;
  /** The element before each one that has one. */
  before: Map<DomElement, DomElement>;
  /** Elements in each one, itself included. */
  sizes: Map<unknown, number>;
  /** The length of the longest value of an attribute, or of any for an escaped name; 0 when all are short. */
  longest: (attribute: string) => number;
  /** The most text and comments in a row, which some tests pass one by one. */
  gap: number;
  /** As if one element were the deepest and had the most siblings. */
  worst: Place;
}

function pageSizeOf(elements: DomElement[]): PageSize {
  const places = placesOf(elements);
  const worst: Place = { depth: 1, siblings: 1, mostSiblings: 1, allSiblings: 1 };
  for (const { depth, siblings, allSiblings } of places.values()) {
    worst.depth = Math.max(worst.depth, depth);
    worst.siblings = Math.max(worst.siblings, siblings);
    worst.allSiblings = Math.max(worst.allSiblings, allSiblings);
  }
  const lengths = new Map<string, number>();
  for (const { attribs } of elements) {
    for (const [name, value] of Object.entries(attribs)) if (value.length > (lengths.get(name) ?? SHORT_ATTRIBUTE)) lengths.set(name, value.length);
  }
  const before = new Map<DomElement, DomElement>();
  const last = new Map<unknown, DomElement>();
  for (const el of elements) {
    const previous = last.get(el.parent);
    if (previous !== undefined) before.set(el, previous);
    last.set(el.parent, el);
  }
  const sizes = new Map<unknown, number>();
  for (const el of [...elements].reverse()) {
    const size = (sizes.get(el) ?? 0) + 1;
    sizes.set(el, size);
    sizes.set(el.parent, (sizes.get(el.parent) ?? 0) + size);
  }
  let gap = 0;
  for (const el of elements) {
    let run = 0;
    for (const child of el.children) {
      run = child.type === "text" || child.type === "comment" ? run + 1 : 0;
      gap = Math.max(gap, run);
    }
  }
  return { elements: elements.length, places, before, sizes, gap, longest: (name) => (name.includes(ESCAPED) ? [...lengths.values()].reduce((most, length) => Math.max(most, length), 0) : (lengths.get(name) ?? 0)), worst: { ...worst, mostSiblings: worst.siblings } };
}

/** Upper bound for the elements a selector visits, stopping once it passes the budget. */
function matchCost(selector: string, candidates: DomElement[], page: PageSize, budget: number): number {
  const walks = readWalks(selector, page);
  const known = new Map<Place, number>();
  // :has() reads what is inside the element, or beside it.
  const hasInside = selector.includes(":has(");
  const readsBeside = hasInside && /:has\([^)]*[+~]/.test(selector);
  let cost = 0;
  for (const el of candidates) {
    const place = page.places.get(el) ?? page.worst;
    let visits = hasInside ? undefined : known.get(place);
    if (visits === undefined) known.set(place, (visits = visitsOf(walks, place, page, budget, page.sizes.get(readsBeside ? el.parent : el))));
    cost += visits;
    if (cost > budget) break;
  }
  return cost;
}

/** The parts of a selector that take work: how often it walks up and sideways, and what it tests on the way. */
interface Walks {
  /** Descendant combinators. */
  up: number;
  /** Compounds that stand side by side; the last run holds the element itself. */
  runs: { tildes: number; counts: number }[];
  /** Searches in long attribute values and long rows of comments, in element tests. */
  searches: number;
  /** Selectors in :is(), :not() and :has(). */
  inner: { walks: Walks; isHas: boolean }[];
}
/** Attribute values up to this length are part of testing an element. */
const SHORT_ATTRIBUTE = 2_000;
/** The same for text and comments in a row. */
const SHORT_GAP = 50;
/** Characters compared in the time that a test takes. */
const SEARCH_SPEED = 200;
/** Passing a sibling takes this much of the time that testing a selector on it takes. */
const COUNT_COST = 1 / 16;
/** The same for a step from one compound to the next, there and back. */
const STEP_COST = 1 / 2;

/** Stands for an escaped character. */
const ESCAPED = "\u0001";

/** `text` is a selector as readSelector writes it. */
function readWalks(text: string, { longest, gap }: PageSize): Walks {
  const start = (): Walks => ({ up: 0, runs: [{ tildes: 0, counts: 0 }], searches: 0, inner: [] });
  const root = start();
  const open: { walks: Walks; isHas: boolean; outer: Walks | null }[] = [{ walks: root, isHas: false, outer: null }];
  const tokens = text
    .replace(/\\[\s\S]/g, ESCAPED)
    .matchAll(/"[^"]*"|'[^']*'|\[(?:[^\]"']|"[^"]*"|'[^']*')*\]|\.[^\s.#:,()[\]>+~]+|:(has|is|not)\(|:(?:nth-[a-z-]*\([^()]*\)|(?:first|last|only)-of-type|only-child|(first-child|last-child|empty))| ([>+~]) |[ ,()]/g);
  for (const [token, group, passing, combinator] of tokens) {
    const level = open.at(-1);
    const run = level?.walks.runs.at(-1);
    if (level === undefined || run === undefined) break;
    const { walks, outer, isHas } = level;
    if (token.startsWith("[") || token.startsWith(".")) {
      const name = token.startsWith(".") ? "class" : /^\[\s*([^\s~*=]+)\s*[~*]=/.exec(token)?.[1]?.toLowerCase();
      const length = name === undefined ? 0 : longest(name);
      walks.searches += (length * token.length) / SEARCH_SPEED;
    } else if (passing !== undefined) {
      if (gap > SHORT_GAP) walks.searches += gap * COUNT_COST;
    } else if (group !== undefined) {
      const inner = { walks: start(), isHas: group === "has" };
      walks.inner.push(inner);
      open.push({ ...inner, outer: walks });
    } else if (token === ")") {
      if (open.length > 1) open.pop();
    } else if (token === ",") {
      if (outer === null) continue;
      const inner = { walks: start(), isHas };
      outer.inner.push(inner);
      open[open.length - 1] = { ...inner, outer };
    } else if (combinator === "~") run.tildes += 1;
    else if (combinator === "+" || token.startsWith(":")) run.counts += 1;
    else if (token === " " || combinator === ">") {
      if (token === " ") walks.up += 1;
      walks.runs.push({ tildes: 0, counts: 0 });
    }
  }
  return root;
}

function visitsOf({ up, runs, searches, inner }: Walks, place: Place, page: PageSize, limit: number, inside = page.elements): number {
  let beside = 1;
  let counts = 0;
  const [last, ...others] = [...runs].reverse();
  for (const run of others) {
    if (run.tildes > 0) beside *= choices(place.mostSiblings, run.tildes, limit);
    counts += run.counts;
    if (beside > limit) return beside;
  }
  const own = choices(place.siblings, last?.tildes ?? 0, limit);
  const visits = own * beside * choices(place.depth, up, limit);
  let tests = 1 + searches;
  for (const { walks, isHas } of inner) {
    if (visits * tests > limit) break;
    tests += isHas ? visitsOf(walks, page.worst, page, limit) * inside : visitsOf(walks, place, page, limit, inside);
  }
  // The last step up reaches each element around it once for every way to get there.
  const counted = own * place.siblings * (last?.counts ?? 0) + own * beside * choices(place.depth, up - 1, limit) * place.allSiblings * counts;
  return visits * tests + counted * COUNT_COST;
}

/** Ways to pick up to `count` of `size` elements in order: what a search tries before it gives up. */
function choices(size: number, count: number, limit: number): number {
  let total = 1;
  let ways = 1;
  for (let picked = 1; picked <= Math.min(count, size) && total <= limit; picked += 1) {
    ways *= (size - picked + 1) / picked;
    total += ways;
  }
  return total;
}

/** A name as it reads in clean CSS. */
function cleanName(name: string): string {
  return hasForeignSpace(name) ? cleanCss(name) : name;
}

/** Elements by "*", "tag", ".class", "tag.class", "#id" and "tag#id". */
function indexElements(elements: DomElement[], quirks: boolean): Map<string, DomElement[]> {
  const index = new Map<string, DomElement[]>([["*", elements]]);
  const spelled = (name: string) => (quirks ? name.toLowerCase() : name);
  for (const el of elements) {
    const names = new Set((el.attribs["class"] ?? "").split(/[ \t\n\r\f]+/).filter(Boolean).map((name) => `.${spelled(cleanName(name))}`));
    if (el.attribs["id"]) names.add(`#${spelled(cleanName(el.attribs["id"]))}`);
    const tag = el.tagName.toLowerCase();
    for (const key of [tag, ...[...names].flatMap((name) => [name, `${tag}${name}`])]) {
      const known = index.get(key);
      if (known === undefined) index.set(key, [el]);
      else known.push(el);
    }
  }
  return index;
}
