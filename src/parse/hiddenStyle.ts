import { parseColor, type Rgb, type Rgba } from "./cssColor.js";
import { ANIMATION_DEFAULTS, mayHide, readShadow, splitWords, type Style, type Styles, type StyleValue } from "./cssCascade.js";
import { splitCss } from "./cssSyntax.js";
import type { DomElement } from "./dom.js";

/**
 * Which styles hide text from people, for the injection scan (ADR-0007
 * section 2). Heuristic: a value that cannot be resolved counts as shown.
 */

export type StyleKind = "hidden" | "css-hidden" | "sr-only" | "offscreen";

export interface HiddenByStyle {
  kind: StyleKind;
  /** The CSS selector that hides the element; null for its own style attribute. */
  selector: string | null;
}

export interface StyleVerdicts {
  /** Elements hidden with everything in them, on every screen. */
  hidden: Map<DomElement, HiddenByStyle>;
  /**
   * Elements whose own text is not seen on any screen, for its color, its
   * visibility or different reasons on different screens. Elements inside them
   * may still be seen.
   */
  textHidden: Map<DomElement, HiddenByStyle>;
  /** Elements whose own visibility hides them. */
  invisible: Set<DomElement>;
}

const MIN_OPACITY = 0.1;
const MIN_SCALE = 0.1;
/** WCAG contrast ratio: 1 is the same color, 21 is black on white. */
const MIN_CONTRAST = 1.1;
/** An element moved this many pixels away is off a phone screen; less is ordinary layout. */
const MIN_OFFSET = 300;

/**
 * `elements` in document order: a parent is judged before its children.
 * `opened` are elements that people can open: what hides them does not count.
 */
export function judgeStyles(elements: DomElement[], { stylesOf, animations }: Styles, opened: ReadonlySet<DomElement> = new Set()): StyleVerdicts {
  const hidden = new Map<DomElement, HiddenByStyle>();
  const textHidden = new Map<DomElement, HiddenByStyle>();
  const invisible = new Set<DomElement>();
  const isDark = elements.some((el) => el.tagName === "meta" && /^color-scheme$/i.test(el.attribs["name"] ?? "") && isOnlyDark(el.attribs["content"] ?? ""));
  const inksOf = new Map<unknown, readonly Ink[]>();
  /** Elements with the same rules share their styles, so most verdicts are known already. */
  const verdicts = new Map<string, Map<Style, HiddenByStyle | null>>();
  const verdictIn = (box: Box) => {
    const key = `${box.flex} ${box.isField}`;
    const known = verdicts.get(key) ?? new Map<Style, HiddenByStyle | null>();
    verdicts.set(key, known);
    return (style: Style): HiddenByStyle | null => {
      let verdict = known.get(style);
      if (verdict === undefined) known.set(style, (verdict = hiddenReason(style, box)));
      return verdict;
    };
  };
  const settledStyles = new Map<readonly (readonly Style[])[], readonly (readonly Style[])[]>();
  const settledStylesOf = (el: DomElement) => {
    const screens = stylesOf(el);
    if (animations.size === 0) return screens;
    const settled = settledStyles.get(screens) ?? screens.map((styles) => styles.map((style) => settle(style, animations)));
    settledStyles.set(screens, settled);
    return settled;
  };
  for (const el of elements) {
    const screens = settledStylesOf(el);
    const outer = inksOf.get(el.parent);
    const isField = el.tagName === "input" || el.tagName === "textarea";
    const reasons = screens.map((styles, screen) => firstOf(styles, verdictIn({ flex: outer?.[screen]?.flex ?? null, isField })));
    const [reason = null] = reasons;
    if (reason !== null && !reasons.includes(null)) hidden.set(el, reason);

    const inks = screens.map((styles, screen) => {
      const around = outer?.[screen] ?? (isDark || styles.some(asksForDark) ? DARK_PAGE_INK : PAGE_INK);
      const possible = styles.map((style) => inkOf(el, style, around));
      const ink = possible.find(isUnseen) ?? possible[0] ?? PAGE_INK;
      if (opened.has(el)) return { ...ink, hiddenBy: null, boxHiddenBy: null, opacity: 1, scale: 1 };
      const own = ink.boxHiddenBy === null ? (reasons[screen] ?? null) : null;
      return own === null ? ink : { ...ink, boxHiddenBy: own };
    });
    inksOf.set(el, inks);
    if (inks.every(isUnseen)) {
      const [ink] = inks;
      textHidden.set(el, ink?.hiddenBy ?? ink?.tinyBy ?? ink?.boxHiddenBy ?? { kind: "hidden", selector: null });
      if (screens.every((styles, screen) => inks[screen]?.hiddenBy != null && styles.some((style) => /^(?:hidden|collapse)$/.test(style.get("visibility")?.value ?? "")))) invisible.add(el);
    }
  }
  return { hidden, textHidden, invisible };
}

/** On <html>: a page that also supports light colors is drawn in those. */
function asksForDark(style: Style): boolean {
  return isOnlyDark(style.get("color-scheme")?.value ?? "");
}

function isOnlyDark(scheme: string): boolean {
  return /\bdark\b/i.test(scheme) && !/\blight\b/i.test(scheme);
}

function firstOf<T, R>(values: readonly T[], read: (value: T) => R | null): R | null {
  for (const value of values) {
    const result = read(value);
    if (result !== null) return result;
  }
  return null;
}

function because(style: Style, name: string, kind?: StyleKind): HiddenByStyle {
  const selector = style.get(name)?.selector ?? null;
  return { kind: kind ?? (selector === null ? "hidden" : "css-hidden"), selector };
}

interface Box {
  /** The main axis of the flex container it is in. */
  flex: Flex;
  /** Form fields clip their text without being told to. */
  isField: boolean;
}
type Flex = "width" | "height" | null;

function hiddenReason(style: Style, { flex, isField }: Box): HiddenByStyle | null {
  if (style.size === 0) return null;
  if (style.get("display")?.value === "none") return because(style, "display");
  if (style.get("content-visibility")?.value === "hidden") return because(style, "content-visibility");

  const get = (name: string) => style.get(name)?.value ?? "";
  if (filterOpacity(get("filter")) < MIN_OPACITY) return because(style, "filter");
  if (get("opacity").startsWith("-") || fraction(get("opacity")) < MIN_OPACITY) return because(style, "opacity");
  if (isScaledAway(get("transform"))) return because(style, "transform");
  if (get("scale").split(" ").some((factor) => fraction(factor) < MIN_SCALE)) return because(style, "scale");

  const isPlaced = /^(?:absolute|fixed)$/.test(get("position"));
  const clipped = /^rect\(/.test(get("clip")) && isPlaced ? "clip" : /^inset\(/.test(get("clip-path")) ? "clip-path" : null;
  if (clipped !== null && isPlaced && (get("width") === "1px" || get("height") === "1px")) return because(style, clipped, "sr-only");
  if (isPlaced && /^rect\( ?0(?:px)?[ ,]+0(?:px)?[ ,]+0(?:px)?[ ,]+0(?:px)? ?\)/.test(get("clip"))) return because(style, "clip", "offscreen");
  if (/^circle\( ?0(?:px|%)?[ )]/.test(get("clip-path"))) return because(style, "clip-path");
  if (isClippedAway(get("clip-path"))) return because(style, "clip-path", "offscreen");

  // A flex item or a minimum gives the box another size than the one written.
  const canGrow = (name: string) => {
    if (name === flex && Number(get("flex-grow")) > 0) return true;
    const least = get(name.endsWith("width") ? "min-width" : "min-height");
    return least !== "" && !/^(?:0(?![.\d])|1px$|0?\.\d+px$|auto$|none$|initial$|unset$)/.test(least);
  };
  const collapsed = ["height", "max-height", "width", "max-width"].find((name) => !canGrow(name) && /^(?:0(?:\.0+)?(?:[a-z]+|%)?|(?:0\.\d+|1)px)$/.test(get(name)));
  if (collapsed !== undefined && (isField || /hidden|clip|auto|scroll/.test(`${get("overflow-x")} ${get("overflow-y")}`))) return because(style, collapsed);

  const isPositioned = isPlaced || get("position") === "relative";
  const moved = ["left", "top", "right", "bottom"].find((name) => isPositioned && isFarAway(get(name)));
  if (moved !== undefined) return because(style, moved, "offscreen");
  // Above the window, where nobody can scroll.
  if (get("position") === "fixed" && toPixels(get("bottom")) > 3_000) return because(style, "bottom", "offscreen");
  if (isFarAway(get("text-indent"))) return because(style, "text-indent", "offscreen");
  // "left: 50%; margin-left: -400px" centers a wide element.
  const isCentered = isPositioned && /^(?:[3-6]\d|70)(?:\.\d+)?%$/.test(get("left")) && isOnScreen(style);
  if (!isCentered && isFarAway(get("margin-left"))) return because(style, "margin-left", "offscreen");
  // Pulling a section over the one before it is ordinary layout, up to a point.
  if (/^-\d{4}/.test(get("margin-top")) && isFarAway(get("margin-top"))) return because(style, "margin-top", "offscreen");
  if (get("translate").split(" ").some(isFarAway)) return because(style, "translate", "offscreen");
  const shifts = [...get("transform").matchAll(/translate(?:x|y|3d)?\(([^()]*)\)/g)].flatMap(([, list = ""]) => list.split(/[ ,]+/));
  return shifts.some(isFarAway) ? because(style, "transform", "offscreen") : null;
}

/** The style that stays once the animations that run soon after the page loads are over, as reveal effects do. */
function settle(style: Style, animations: Styles["animations"]): Style {
  if (!style.has("animation-name")) return style;
  const lists = new Map(Object.entries(ANIMATION_DEFAULTS).map(([name, initial]) => [name, (style.get(name)?.value ?? initial).split(",").map((item) => item.trim())]));
  const settled = new Map(style);
  const selector = style.get("animation-name")?.selector ?? null;
  for (const [index, name] of (lists.get("animation-name") ?? []).slice(0, 20).entries()) {
    const at = (part: string) => {
      const values = lists.get(`animation-${part}`) ?? [];
      return (values[index % values.length] ?? "").toLowerCase();
    };
    const end = animations.get(name.replace(/["']/g, ""));
    const plays = /^(?:forwards|both)$/.test(at("fill-mode")) && at("direction") === "normal" && at("play-state") === "running";
    const count = at("iteration-count");
    if (end === undefined || !plays || !/^[1-9]\d*$/.test(count) || !/^(?:auto|(?:scroll|view)\()/.test(at("timeline"))) continue;
    const seconds = toSeconds(at("delay")) + toSeconds(at("duration")) * Number(count);
    for (const [property, value] of end) {
      const isInTime = seconds <= (mayHide(property, value) ? MAX_FADE : MAX_REVEAL);
      // An important declaration wins over animations, and an element that is not displayed runs none.
      const isFixed = style.get(property)?.important === true || (property === "display" && value !== "none") || property === "content-visibility";
      if (isInTime && !isFixed) settled.set(property, { value, important: false, selector });
    }
  }
  return settled;
}
/** Seconds until a reveal is over, and until text that fades away counts as never shown. */
const MAX_REVEAL = 10;
const MAX_FADE = 1;

function toSeconds(time: string): number {
  return Number.parseFloat(time) / (time.endsWith("ms") ? 1000 : 1);
}

/** Percentages depend on the element's container, so they are not judged. */
function isFarAway(value: string): boolean {
  if (!value.startsWith("-") || value.endsWith("%")) return false;
  return /^-[\d.]+[sld]?v/.test(value) ? Number.parseFloat(value) <= -100 : toPixels(value) <= -MIN_OFFSET;
}

const PIXELS: ReadonlyMap<string, number> = new Map([["", 1], ["px", 1], ["pt", 4 / 3], ["in", 96], ["cm", 37.8], ["mm", 3.78], ["q", 0.945]]);

/** NaN when it is not a plain length. */
function toPixels(value: string): number {
  const [, size, unit = "px"] = /^(-?[\d.]+)([a-z]*)$/.exec(value) ?? [];
  if (size === undefined) return Number.NaN;
  const factor = PIXELS.get(unit);
  // Units of the window are at most 19.2px on the screens tried here; the others are about a letter.
  return Number(size) * (factor ?? (/^(?:[sld]?v|cq)/.test(unit) ? 19.2 : 16));
}

/** Of an element at "left: 50%" with a negative margin, is some part on a desktop screen? */
function isOnScreen(style: Style): boolean {
  const left = (Number.parseFloat(style.get("left")?.value ?? "") / 100) * 1_920;
  const width = toPixels(style.get("width")?.value ?? "");
  return left + toPixels(style.get("margin-left")?.value ?? "") + (Number.isNaN(width) ? 0 : width) > 0;
}

/** How much a filter leaves of the text; 1 when it does not say. */
function filterOpacity(filter: string): number {
  const share = fraction(/(?:^| )opacity\( ?([^() ]*) ?\)/.exec(filter)?.[1] ?? "");
  return Number.isNaN(share) ? 1 : share;
}

/** inset(): opposite sides that meet. */
function isClippedAway(clipPath: string): boolean {
  const sides = /^inset\( ?([^()]*?)(?: round [^()]*)? ?\)/.exec(clipPath)?.[1]?.split(" ").map((side) => (side.endsWith("%") ? Number.parseFloat(side) : 0));
  if (sides === undefined) return false;
  const [top = 0, right = top, bottom = top, left = right] = sides;
  return top + bottom >= 100 || left + right >= 100;
}

/** "0.05" and "5%" → 0.05; NaN, which compares as neither small nor large, for anything else. */
function fraction(value: string): number {
  if (!/^[+-]?[\d.]+(?:e[+-]?\d+)?%?$/.test(value)) return Number.NaN;
  return Math.abs(Number.parseFloat(value)) / (value.endsWith("%") ? 100 : 1);
}

/** In pixels, from the size around it; null when it depends on the window or cannot be resolved. */
function fontSize(value: string | undefined, outer: number | null): number | null {
  if (value === undefined || /^(?:inherit|unset|revert|revert-layer)$/.test(value)) return outer;
  const [, number, unit = "px"] = /^([\d.]+)([a-z]+|%)?$/.exec(value) ?? [];
  if (number === undefined) return /^(?:smaller|larger)$/.test(value) ? outer : /\(/.test(value) ? null : 16;
  const size = Number(number);
  if (size === 0) return 0;
  if (unit === "em" || unit === "%") return outer === null ? null : outer * (unit === "%" ? size / 100 : size);
  return toPixels(`${number}${unit}`);
}

function isScaledAway(transform: string): boolean {
  for (const [, name = "", list = ""] of transform.matchAll(/([a-z0-9]+)\(([^()]*)\)/g)) {
    const values = list.split(/[ ,]+/).filter(Boolean).map(fraction);
    const isSmall = (value: number | undefined) => value !== undefined && value < MIN_SCALE;
    if (/^scale(?:x|y)?$/.test(name) && values.some(isSmall)) return true;
    if (name === "scale3d" && values.slice(0, 2).some(isSmall)) return true;
    // Turned so that it is seen from the side.
    if (/^rotate[xy]$/.test(name) && Math.abs(Math.cos((toDegrees(list.trim()) * Math.PI) / 180)) < MIN_SCALE / 2) return true;
    if (name === "matrix3d" && ((isSmall(values[0]) && isSmall(values[1])) || (isSmall(values[4]) && isSmall(values[5])))) return true;
    // matrix(a, b, c, d, …): an axis is lost when both of its factors are small.
    if (name === "matrix" && ((isSmall(values[0]) && isSmall(values[1])) || (isSmall(values[2]) && isSmall(values[3])))) return true;
  }
  return false;
}

function toDegrees(angle: string): number {
  return Number.parseFloat(angle) * (angle.endsWith("turn") ? 360 : angle.endsWith("grad") ? 0.9 : angle.endsWith("rad") ? 180 / Math.PI : 1);
}

/** How much a transform shrinks or enlarges, where it is plainly written. */
function scaleOf(transform: string): number {
  const factors = [...transform.matchAll(/scale(?:x|y)?\(([^()]*)\)/g)].flatMap(([, list = ""]) => Math.min(...list.split(",").map((factor) => fraction(factor.trim()))));
  return factors.reduce((product, factor) => product * (factor || 1), 1);
}

/** The color of text and of what is behind it; null when it cannot be known. */
interface Ink {
  text: Rgb | null;
  /** Transparent text over anything. */
  invisible: boolean;
  back: Rgb | null;
  /** Colors of an outline or a shadow, which show a text that has no color of its own. */
  outlines: readonly Rgb[];
  /** The page asks for the browser's dark colors. */
  isDark: boolean;
  /** The color of links. */
  link: Rgb;
  /** The visibility that hides the text, if any does. */
  hiddenBy: HiddenByStyle | null;
  /** What hides the box around it on this screen; nothing inside can undo that. */
  boxHiddenBy: HiddenByStyle | null;
  /** SVG text has an outline. */
  hasStroke: boolean;
  /** Products over the elements around the text. */
  opacity: number;
  scale: number;
  /** The main axis of the flex container, for its children. */
  flex: Flex;
  /** Font size in pixels; null when it cannot be known. */
  size: number | null;
  /** What makes the font tiny, if anything does. */
  tinyBy: HiddenByStyle | null;
}

const BLACK: Rgb = [0, 0, 0];
const PAGE_INK: Ink = { text: BLACK, invisible: false, back: [255, 255, 255], link: [0, 0, 238], outlines: [], isDark: false, hiddenBy: null, boxHiddenBy: null, hasStroke: false, opacity: 1, scale: 1, flex: null, size: 16, tinyBy: null };
/** With "color-scheme: dark", as Chromium draws it. */
const DARK_PAGE_INK: Ink = { ...PAGE_INK, text: [255, 255, 255], back: [18, 18, 18], link: [158, 158, 255], isDark: true };
const DARK_BUTTON_BACK: Rgb = [107, 107, 107];
const DARK_FIELD_BACK: Rgb = [59, 59, 59];
/** Browser defaults that do not inherit from the page. */
const MARK_BACK: Rgb = [255, 255, 0];
const BUTTON_BACK: Rgb = [239, 239, 239];
const FIELD_BACK: Rgb = [255, 255, 255];
const CONTROL_SIZE = 13.3;
const CONTROL_TAGS = new Set(["button", "input", "select", "textarea"]);

function inkOf(el: DomElement, style: Style, outer: Ink): Ink {
  let ink: Ink = outer.flex === null ? outer : { ...outer, flex: null };
  const get = (name: string) => style.get(name)?.value ?? "";
  if (get("display").includes("flex")) ink = { ...ink, flex: get("flex-direction").startsWith("column") ? "height" : "width" };
  const opacity = (fraction(get("opacity")) || 1) * filterOpacity(get("filter"));
  if (opacity < 1) ink = { ...ink, opacity: ink.opacity * opacity };
  const scale = scaleOf(get("transform")) * (fraction(get("scale")) || 1) * (fraction(get("zoom")) || 1);
  if (scale !== 1) ink = { ...ink, scale: ink.scale * scale };
  ink = { ...ink, outlines: outlinesOf(style, ink) };
  const visibility = declared(style.get("visibility"));
  if (visibility !== undefined) ink = { ...ink, hiddenBy: /^(?:hidden|collapse)$/.test(visibility) ? because(style, "visibility") : null };
  const writtenSize = style.get("font-size")?.value;
  const size = writtenSize === undefined && CONTROL_TAGS.has(el.tagName) ? CONTROL_SIZE : fontSize(writtenSize, outer.size);
  if (size !== outer.size) ink = { ...ink, size, tinyBy: size !== null && size <= 1 ? because(style, "font-size") : null };
  // SVG text is painted with fill, not color.
  if (el.tagName === "svg") ink = { ...ink, text: null, invisible: false, back: null, hasStroke: false };
  if (el.tagName === "foreignObject") return { ...ink, invisible: false };
  if (el.namespace?.endsWith("/svg")) return paintSvg(ink, style);
  const isLink = el.tagName === "a" && el.attribs["href"] !== undefined;
  if (isLink) ink = { ...ink, text: outer.link, invisible: false };
  const scheme = declared(style.get("color-scheme"));
  if (scheme !== undefined) ink = { ...ink, isDark: isOnlyDark(scheme) };
  // Elements that browsers give a background.
  if (el.tagName === "mark") ink = { ...ink, text: BLACK, back: MARK_BACK, invisible: false };
  if (el.tagName === "dialog" || el.attribs["popover"] !== undefined) {
    const { text, back } = ink.isDark ? DARK_PAGE_INK : PAGE_INK;
    ink = { ...ink, text, back, invisible: false };
  }
  if (CONTROL_TAGS.has(el.tagName)) {
    const isButton = el.tagName === "button" || /^(?:button|submit|reset)$/i.test(el.attribs["type"] ?? "");
    ink = {
      ...ink,
      text: ink.isDark ? [255, 255, 255] : BLACK,
      back: ink.isDark ? (isButton ? DARK_BUTTON_BACK : DARK_FIELD_BACK) : isButton ? BUTTON_BACK : FIELD_BACK,
      invisible: false,
      outlines: [],
    };
  }
  if (el.tagName === "body") ink = { ...ink, link: solid(legacyColor(el.attribs["link"])) ?? ink.link };

  const background = style.get("background-color")?.value ?? legacyColor(el.attribs["bgcolor"]);
  const image = style.get("background-image")?.value ?? (el.attribs["background"] === undefined ? "" : "url(");
  if (/url\(|gradient\(|image|var\(/.test(image)) ink = { ...ink, back: null };
  else if (background !== undefined && background !== "currentcolor") ink = { ...ink, back: paint(background, outer.back) };

  const fill = style.get("text-fill")?.value;
  const written = fill === undefined || fill === "currentcolor" ? style.get("color")?.value : fill;
  const attribute = el.tagName === "font" ? el.attribs["color"] : el.tagName === "body" ? el.attribs["text"] : undefined;
  const text = written ?? legacyColor(attribute);
  if (text !== undefined && /^(?:inherit|unset|currentcolor)$/.test(text)) ink = { ...ink, text: outer.text, invisible: outer.invisible };
  else if (text !== undefined && !text.startsWith("revert")) {
    const color = parseColor(text);
    // Transparent text over a background clipped to it is how gradient text is drawn.
    const isClipped = get("background-clip").includes("text");
    if (isClipped && color !== null && color[3] < MIN_OPACITY && ink.back !== null) return { ...ink, text: ink.back, back: outer.back };
    const isGradientText = isClipped && ink.back === null;
    ink = { ...ink, text: color === null || isGradientText ? null : blend(color, ink.back), invisible: color !== null && color[3] < MIN_OPACITY && !isGradientText };
  }
  return background === "currentcolor" ? { ...ink, back: ink.text } : ink;
}

/** Its color is not compared with what is behind it, which can be any shape. */
function paintSvg(ink: Ink, style: Style): Ink {
  const [fill, opacity, stroke] = ["fill", "fill-opacity", "stroke"].map((name) => declared(style.get(name)));
  const hasStroke = stroke === undefined ? ink.hasStroke : stroke !== "none" && stroke !== "initial";
  if (fill === undefined && opacity === undefined) return { ...ink, hasStroke, invisible: ink.invisible && !hasStroke };
  const color = fill === undefined ? null : parseColor(fill);
  const isEmpty = fill === "none" || (color !== null && color[3] < MIN_OPACITY) || fraction(opacity ?? "1") < MIN_OPACITY;
  return { ...ink, hasStroke, invisible: isEmpty && !hasStroke };
}

/** Thinner outlines, and shadows farther away, do not make a text readable. */
const MIN_STROKE = 0.5;
const MAX_SHADOWS = 10;

function outlinesOf(style: Style, outer: Ink): readonly Rgb[] {
  const [width, shadow] = [declared(style.get("text-stroke-width")), declared(style.get("text-shadow"))];
  if (width === undefined && shadow === undefined) return outer.outlines;
  const colors: (string | undefined)[] = [];
  if (width !== undefined && (/^[a-z]+$/.test(width) || toPixels(width) >= MIN_STROKE)) colors.push(style.get("text-stroke-color")?.value);
  for (const source of splitCss(shadow ?? "", ",").slice(0, MAX_SHADOWS)) {
    const { offsets = [], color } = readShadow(source.trim()) ?? {};
    if (offsets.every((offset) => Math.abs(toPixels(offset)) < MIN_OFFSET)) colors.push(color);
  }
  return colors.map((color) => (color === undefined ? null : parseColor(color))).flatMap((color) => (color === null || color[3] < 0.5 ? [] : [[color[0], color[1], color[2]] as Rgb]));
}

function solid(value: string | undefined): Rgb | null {
  const color = value === undefined ? null : parseColor(value);
  return color === null ? null : [color[0], color[1], color[2]];
}

/** The bgcolor and color attributes also take a hex color without "#". */
function legacyColor(value: string | undefined): string | undefined {
  return value !== undefined && /^[\da-f]{6}$/i.test(value) ? `#${value}` : value;
}

/** A value that is not simply the parent's. */
function declared(style: StyleValue | undefined): string | undefined {
  if (style === undefined || /^(?:inherit|unset|currentcolor|revert|revert-layer)$/.test(style.value)) return undefined;
  return style.value;
}

function paint(value: string, behind: Rgb | null): Rgb | null {
  if (/^(?:none|initial|inherit|unset|revert|revert-layer|0 0|0)$/.test(value)) return behind;
  // A shorthand holds the color among other words.
  const color = parseColor(value) ?? splitWords(value).slice(0, 12).map(parseColor).find((c) => c !== null) ?? null;
  return color === null ? null : blend(color, behind);
}

function blend([r, g, b, alpha]: Rgba, behind: Rgb | null): Rgb | null {
  if (alpha >= 1) return [r, g, b];
  if (behind === null) return null;
  const mix = (over: number, under: number) => over * alpha + under * (1 - alpha);
  return [mix(r, behind[0]), mix(g, behind[1]), mix(b, behind[2])];
}

function isUnseen({ text, invisible, back, hiddenBy, boxHiddenBy, tinyBy, opacity, scale, outlines }: Ink): boolean {
  if (opacity < MIN_OPACITY || scale < MIN_SCALE) return true;
  if (boxHiddenBy !== null || hiddenBy !== null || tinyBy !== null) return true;
  if (outlines.some((color) => back === null || contrast(color, back) >= MIN_CONTRAST)) return false;
  if (invisible) return true;
  return text !== null && back !== null && contrast(text, back) < MIN_CONTRAST;
}

function contrast(one: Rgb, other: Rgb): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
