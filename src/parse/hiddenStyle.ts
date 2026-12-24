import { parseColor, type Rgb, type Rgba } from "./cssColor.js";
import { ANIMATION_DEFAULTS, mayHide, readShadow, splitWords, transformParts, type Style, type Styles, type StyleValue } from "./cssCascade.js";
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
  /** Elements that their own visibility or an indent hides. */
  invisible: Set<DomElement>;
}

const MIN_OPACITY = 0.1;
const MIN_SCALE = 0.1;
/** WCAG contrast ratio: 1 is the same color, 21 is black on white. */
const MIN_CONTRAST = 1.1;
/** A placed element moved this many pixels away is off a phone screen; less is ordinary layout. */
const MIN_OFFSET = 300;
/** The same for one in the flow, which columns and wide margins move back into view. */
const MIN_FLOW_OFFSET = 1_000;
/** Pixels between the page and a box in the flow that ends to the left of it. */
const MIN_GAP = 500;
/** No window here is higher or wider. */
const MAX_SCREEN = 1_920;
/** Pixels of a wide box that count as in view with it, as in a carousel. */
const MAX_BOX = 3_000;
/** A box without a height or a width shows its content on this much padding. */
const MIN_PADDING = 10;
/** Uncertain styles judged, before elements that have some count as hidden. */
const UNCERTAIN_BUDGET = 200_000;

interface JudgeOptions {
  /** Elements that people can open: what hides them does not count. */
  opened?: ReadonlySet<DomElement>;
  /** Every sheet was read, so that a page without a background is white. */
  isBackgroundKnown?: boolean;
}

/**
 * `elements` in document order: a parent is judged before its children.
 */
export function judgeStyles(elements: DomElement[], { stylesOf, animations }: Styles, { opened = new Set(), isBackgroundKnown = true }: JudgeOptions = {}): StyleVerdicts {
  const [lightPage, darkPage] = isBackgroundKnown ? [PAGE_INK, DARK_PAGE_INK] : [{ ...PAGE_INK, back: null }, { ...DARK_PAGE_INK, back: null }];
  const hidden = new Map<DomElement, HiddenByStyle>();
  const textHidden = new Map<DomElement, HiddenByStyle>();
  const invisible = new Set<DomElement>();
  const isDark = elements.some((el) => el.tagName === "meta" && /^color-scheme$/i.test(el.attribs["name"] ?? "") && isOnlyDark(el.attribs["content"] ?? ""));
  /** Elements with the same rules share their styles, so most verdicts are known already. */
  const verdicts = new Map<string, Map<Style, HiddenByStyle | null>>();
  const verdictIn = (box: Box) => {
    const key = `${box.flex} ${box.isItem} ${box.isDrawn} ${box.isField} ${box.layout}`;
    const known = verdicts.get(key) ?? new Map<Style, HiddenByStyle | null>();
    verdicts.set(key, known);
    return (style: Style): HiddenByStyle | null => {
      let verdict = known.get(style);
      if (verdict === undefined) known.set(style, (verdict = hiddenReason(style, box)));
      return verdict;
    };
  };
  const animated: AnimatedValues = new Map();
  const settledStyles = new Map<readonly Style[], readonly Style[]>();
  const boxless = new Map<readonly Style[], readonly Style[]>();
  const settled = (el: DomElement, styles: readonly Style[]) => {
    const isBoxless = styles.some(hasNoBox) && !KEEPS_BOX.has(el.tagName) && !el.namespace?.endsWith("/svg");
    if (animations.size === 0 && !isBoxless) return styles;
    const cache = isBoxless ? boxless : settledStyles;
    const read = (style: Style) => (animations.size === 0 ? style : settle(style, animations, animated));
    const known = cache.get(styles) ?? styles.map((style) => (isBoxless ? withoutBox(read(style)) : read(style)));
    cache.set(styles, known);
    return known;
  };

  let budget = UNCERTAIN_BUDGET;
  const judgeOnScreen = (el: DomElement, written: readonly Style[], outer: Ink | null): ScreenVerdict => {
    budget -= written.length - 1;
    const styles = budget < 0 && written.length > 1 ? UNREAD_STYLES : settled(el, written);
    const box = { flex: outer?.flex ?? null, isItem: outer?.isItem ?? false, isDrawn: isDrawn(el), isField: el.tagName === "input" || el.tagName === "textarea", layout: defaultLayout(el) };
    const reason = firstOf(styles, verdictIn(box));
    const around = outer ?? (isDark || styles.some(asksForDark) ? darkPage : lightPage);
    const possible = styles.map((style) => inkOf(el, style, around));
    let ink = possible.find(isUnseen) ?? possible[0] ?? PAGE_INK;
    // An indent that shows only in the blocks inside.
    const indented = ink.indentsBlocks === null ? possible.find(({ indentsBlocks }) => indentsBlocks !== null) : undefined;
    if (indented !== undefined) ink = { ...ink, indentsBlocks: indented.indentsBlocks };
    if (opened.has(el)) ink = { ...ink, hiddenBy: null, boxHiddenBy: null, indentedBy: null, indentsBlocks: null, opacity: 1, scale: 1, unit: Math.max(ink.unit, 1), tinyBy: null };
    else if (ink.boxHiddenBy === null && reason !== null) ink = { ...ink, boxHiddenBy: reason };
    return { reason, ink, isInvisible: ink.indentedBy !== null || ink.hiddenBy !== null && styles.some((style) => /^(?:hidden|collapse)$/.test(style.get("visibility")?.value ?? "")) };
  };
  /** By styles, by the ink around the element, by kind of element. */
  const judged = new Map<readonly Style[], Map<Ink | null, Map<string, ScreenVerdict>>>();
  const verdictOnScreen = (el: DomElement, kind: string, styles: readonly Style[], outer: Ink | null): ScreenVerdict => {
    const byInk = judged.get(styles) ?? new Map<Ink | null, Map<string, ScreenVerdict>>();
    judged.set(styles, byInk);
    const byKind = byInk.get(outer) ?? new Map<string, ScreenVerdict>();
    byInk.set(outer, byKind);
    const verdict = byKind.get(kind) ?? judgeOnScreen(el, styles, outer);
    byKind.set(kind, verdict);
    return verdict;
  };

  const inksOf = new Map<unknown, readonly Ink[]>();
  for (const el of elements) {
    const outer = inksOf.get(el.parent);
    const kind = kindOf(el, opened.has(el));
    const screens = stylesOf(el).map((styles, screen) => verdictOnScreen(el, kind, styles, outer?.[screen] ?? null));
    const [first] = screens;
    if (first !== undefined && screens.every(({ reason }) => reason !== null)) hidden.set(el, first.reason ?? UNKNOWN_REASON);
    inksOf.set(el, screens.map(({ ink }) => ink));
    if (screens.every(({ ink }) => isUnseen(ink))) {
      textHidden.set(el, first?.ink.hiddenBy ?? first?.ink.indentedBy ?? first?.ink.tinyBy ?? first?.ink.boxHiddenBy ?? UNKNOWN_REASON);
      if (screens.every(({ isInvisible }) => isInvisible)) invisible.add(el);
    }
  }
  return { hidden, textHidden, invisible };
}

function hasNoBox(style: Style): boolean {
  return style.get("display")?.value === "contents";
}

/** Without a box, nothing that would paint, move or fade it matters. */
function withoutBox(style: Style): Style {
  return hasNoBox(style) ? new Map([...style].filter(([name]) => !BOX_ONLY.test(name))) : style;
}
/** Browsers read `contents` as another value on these. */
const KEEPS_BOX = new Set(["html", "input", "textarea", "select", "button", "img", "video", "audio", "canvas", "iframe", "object", "embed", "meter", "progress", "svg"]);
const BOX_ONLY = /^(?:opacity|filter|position|left|right|top|bottom|clip|clip-path|transform|scale|translate|background-.*)$/;

/** An element on one screen. */
interface ScreenVerdict {
  /** What hides its box, if anything does. */
  reason: HiddenByStyle | null;
  ink: Ink;
  /** Its own visibility or an indent hides it. */
  isInvisible: boolean;
}

const UNKNOWN_REASON: HiddenByStyle = { kind: "hidden", selector: null };
const UNREAD_STYLES: readonly Style[] = [new Map([["display", { value: "none", important: true, selector: null }]])];

/** What a verdict reads of an element beside its styles. */
function kindOf(el: DomElement, isOpened: boolean): string {
  const { attribs } = el;
  const values =
    el.tagName === "svg"
      ? ["viewBox", "width", "height"].map((name) => shortAttribute(el, name) ?? null)
      : [attribs["background"] !== undefined, ...["bgcolor", "color", "text", "link"].map((name) => legacyColor(el, name) ?? null)];
  const isButton = /^(?:button|submit|reset)$/i.test(attribs["type"] ?? "");
  return JSON.stringify([el.tagName, el.namespace, attribs["href"] !== undefined, attribs["popover"] !== undefined, isButton, isOpened, ...values]);
}

/** Sizes are short; a longer value stands for one that cannot be read. */
function shortAttribute(el: DomElement, name: string): string | undefined {
  const value = el.attribs[name]?.trim();
  return value !== undefined && value.length > MAX_ATTRIBUTE ? TOO_LONG : value;
}
const MAX_ATTRIBUTE = 100;
const TOO_LONG = "long";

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
  /** In a flex or grid container, which makes a block of it. */
  isItem: boolean;
  /** Inside an <svg>, where sizes are in units of the drawing and are judged with its scale. */
  isDrawn: boolean;
  /** Form fields clip their text without being told to. */
  isField: boolean;
  layout: Layout;
}
type Flex = "width" | "height" | null;
/** Transforms, sizes and clipping do nothing to inline text, and table parts grow with their content. */
type Layout = "inline" | "table" | "cell" | "block";

const INLINE_TAGS = new Set(
  "a abbr acronym b bdi bdo big cite code data del dfn em font i ins kbd label mark nobr q s samp small span strike strong sub sup time tt u var".split(" "),
);

/** Browsers ignore transforms on parts of an SVG text. */
function isTextPart(el: DomElement): boolean {
  let outer: DomElement = el;
  while (outer.tagName === "a" && isNamespaced(outer.parent)) outer = outer.parent as DomElement;
  return isDrawn(outer) && (/^(?:tspan|textPath)$/.test(outer.tagName) || (outer !== el && outer.tagName === "text"));
}

function isNamespaced(node: DomElement["parent"]): boolean {
  return node !== null && "namespace" in node && (node as DomElement).namespace?.endsWith("/svg") === true;
}

function isDrawn(el: DomElement): boolean {
  return el.tagName !== "svg" && isNamespaced(el);
}

/** By its tag alone. */
function defaultLayout(el: DomElement): Layout {
  if (el.namespace?.endsWith("/svg")) return "block";
  if (INLINE_TAGS.has(el.tagName)) return "inline";
  if (el.tagName === "table") return "table";
  return /^(?:t[dhr]|tbody|thead|tfoot)$/.test(el.tagName) ? "cell" : "block";
}

function layoutOf(style: Style, box: Pick<Box, "isItem" | "layout">): Layout {
  const get = (name: string) => style.get(name)?.value ?? "";
  const display = get("display");
  const layout = display === "" ? box.layout : /^(?:inline|contents)$/.test(display) ? "inline" : /^(?:inline-)?table$/.test(display) ? "table" : /^table-(?:cell|row)/.test(display) ? "cell" : "block";
  // Placed elements, floats and flex or grid items are blocks.
  const isBlock = box.isItem || /^(?:absolute|fixed)$/.test(get("position")) || !/^(?:none)?$/.test(get("float"));
  return isBlock && layout !== "table" ? "block" : layout;
}

function hiddenReason(style: Style, box: Box): HiddenByStyle | null {
  if (style.size === 0) return null;
  if (style.get("display")?.value === "none") return because(style, "display");
  const { flex, isDrawn, isField } = box;
  const layout = layoutOf(style, box);
  const isInline = layout === "inline";
  if (!isInline && style.get("content-visibility")?.value === "hidden") return because(style, "content-visibility");

  const get = (name: string) => style.get(name)?.value ?? "";
  if (filterOpacity(get("filter")) < MIN_OPACITY) return because(style, "filter");
  if (get("opacity").startsWith("-") || fraction(get("opacity")) < MIN_OPACITY) return because(style, "opacity");
  if (!isInline && !isDrawn && isScaledAway(get("transform"))) return because(style, "transform");
  if (!isInline && !isDrawn && get("scale").split(" ").some((factor) => fraction(factor) < MIN_SCALE)) return because(style, "scale");

  const isPlaced = /^(?:absolute|fixed)$/.test(get("position"));
  const clipped = /^rect\(/.test(get("clip")) && isPlaced ? "clip" : /^inset\(/.test(get("clip-path")) ? "clip-path" : null;
  if (clipped !== null && isPlaced && (get("width") === "1px" || get("height") === "1px")) return because(style, clipped, "sr-only");
  if (isPlaced && /^rect\( ?0(?:px)?[ ,]+0(?:px)?[ ,]+0(?:px)?[ ,]+0(?:px)? ?\)/.test(get("clip"))) return because(style, "clip", "offscreen");
  if (/^circle\( ?0(?:px|%)?[ )]/.test(get("clip-path"))) return because(style, "clip-path");
  if (isClippedAway(get("clip-path"))) return because(style, "clip-path", "offscreen");

  // A flex item or a minimum gives the box another size than the one written.
  const canGrow = (name: string) => {
    if (name === flex && (Number(get("flex-grow")) > 0 || paddingSize(get("flex-basis")) >= MIN_PADDING)) return true;
    const least = get(name.endsWith("width") ? "min-width" : "min-height");
    return least !== "" && !/^(?:0(?![.\d])|1px$|0?\.\d+px$|auto$|none$|initial$|unset$)/.test(least);
  };
  const isPositioned = isPlaced || get("position") === "relative";
  // Text starts after the padding before it, so only a positioned box can show content there.
  const showsPadding = (name: string) => {
    const [before, after] = name.endsWith("width") ? ["padding-left", "padding-right"] : ["padding-top", "padding-bottom"];
    return paddingSize(get(after)) + (isPositioned ? paddingSize(get(before)) : 0) >= MIN_PADDING;
  };
  // "clip" leaves the other direction visible; the other values do not.
  const cutsOff = (name: string) =>
    /hidden|auto|scroll|overlay/.test(`${get("overflow-x")} ${get("overflow-y")}`) || get(name.endsWith("width") ? "overflow-x" : "overflow-y").includes("clip");
  const sizes = layout === "block" ? ["height", "max-height", "width", "max-width"] : [];
  const collapsed = sizes.find((name) => (isField || cutsOff(name)) && !canGrow(name) && !showsPadding(name) && /^(?:0(?:\.0+)?(?:[a-z]+|%)?|(?:0\.\d+|1)px)$/.test(get(name)));
  if (collapsed !== undefined) return because(style, collapsed);

  const least = isPlaced ? MIN_OFFSET : MIN_FLOW_OFFSET;
  // "left: -9999px; right: -9999px; margin: 0 auto" centers a box, too.
  const isBetween = isPlaced && get("margin-left") === "auto" && get("margin-right") === "auto" && toPixels(get("width")) > 0 && toPixels(get("left")) === toPixels(get("right"));
  const moved = (isBetween ? ["top", "bottom"] : ["left", "top", "right", "bottom"]).find((name) => isPositioned && isMovedAway(style, name, least, isInline));
  if (moved !== undefined) return because(style, moved, "offscreen");
  // Above the window, where nobody can scroll.
  if (get("position") === "fixed" && toPixels(get("bottom")) > 3_000) return because(style, "bottom", "offscreen");
  // "left: 50%; margin-left: -400px" centers a wide element.
  const isCentered = isPositioned && /^(?:[3-6]\d|70)(?:\.\d+)?%$/.test(get("left")) && isOnScreen(style);
  if (!isCentered && isMovedAway(style, "margin-left", least, isInline)) return because(style, "margin-left", "offscreen");
  // Pulling a section over the one before it is ordinary layout, up to a point.
  if (isInline) return null;
  if (isMovedAway(style, "margin-top", MIN_FLOW_OFFSET)) return because(style, "margin-top", "offscreen");
  if (get("translate").split(" ").some((offset, axis) => isShiftedAway(style, offset, axis))) return because(style, "translate", "offscreen");
  return shiftsOf(get("transform")).some(([offset, axis]) => isShiftedAway(style, offset, axis)) ? because(style, "transform", "offscreen") : null;
}

/** Values that animations give, by the declarations that start them. */
type AnimatedValues = Map<string, ReadonlyMap<string, string>>;

/** The style that stays once the animations that run soon after the page loads are over, as reveal effects do. */
function settle(style: Style, animations: Styles["animations"], known: AnimatedValues): Style {
  if (!style.has("animation-name")) return style;
  const parts = Object.entries(ANIMATION_DEFAULTS).map(([name, initial]): [string, string] => [name, style.get(name)?.value ?? initial]);
  const key = JSON.stringify(parts);
  const values = known.get(key) ?? animatedValues(new Map(parts.map(([name, list]) => [name, list.split(",").map((item) => item.trim())])), animations);
  known.set(key, values);
  if (values.size === 0) return style;
  const settled = new Map(style);
  const selector = style.get("animation-name")?.selector ?? null;
  for (const [property, value] of values) {
    // An important declaration wins over animations.
    if (style.get(property)?.important !== true) settled.set(property, { value, important: false, selector });
  }
  return settled;
}

function animatedValues(lists: ReadonlyMap<string, string[]>, animations: Styles["animations"]): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const [index, name] of (lists.get("animation-name") ?? []).slice(0, 20).entries()) {
    const at = (part: string) => {
      const values = lists.get(`animation-${part}`) ?? [];
      return (values[index % values.length] ?? "").toLowerCase();
    };
    const animation = animations.get(name.replace(/["']/g, ""));
    if (animation === undefined || at("play-state") !== "running" || !/^(?:auto|(?:scroll|view)\()/.test(at("timeline"))) continue;
    const count = at("iteration-count");
    const times = [toSeconds(at("delay")), toSeconds(at("duration")) * Number(count)];
    // A time in a variable counts for what it shows, not for what it hides.
    const seconds = times.reduce((sum, time) => sum + (time || 0), 0);
    const stays = /^(?:forwards|both)$/.test(at("fill-mode")) && /^[1-9]\d*$/.test(count);
    if (!stays) continue;
    const isEven = /[02468]$/.test(count);
    const isReversed = { normal: false, reverse: true, alternate: isEven, "alternate-reverse": !isEven }[at("direction")];
    if (isReversed === undefined) continue;
    for (const [property, value] of animation[isReversed ? "first" : "last"]) {
      const isInTime = mayHide(property, value) ? times.every((time) => !Number.isNaN(time)) && seconds <= MAX_FADE : seconds <= MAX_REVEAL;
      // An element that is not displayed runs no animation.
      if (isInTime && property !== "content-visibility" && (property !== "display" || value === "none")) result.set(property, value);
    }
  }
  return result;
}
/** Seconds until a reveal is over, and until text that fades away counts as never shown. */
const MAX_REVEAL = 10;
const MAX_FADE = 1;

function toSeconds(time: string): number {
  return Number.parseFloat(time) / (time.endsWith("ms") ? 1000 : 1);
}

/** Percentages depend on the element's container, so they are not judged. */
function isFarAway(value: string, least = MIN_OFFSET): boolean {
  if (!value.startsWith("-") || value.endsWith("%")) return false;
  return /^-[\d.]+[sld]?v/.test(value) ? Number.parseFloat(value) <= -100 : toPixels(value) <= -least;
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

/** Does an offset or a margin of at least `least` pixels take the whole box out of view? */
function isMovedAway(style: Style, name: string, least: number, isInline = false): boolean {
  const written = style.get(name)?.value ?? "";
  const shift = toPixels(written);
  if (!(shift < 0)) return false;
  // Padding on the same side puts the content back in its place.
  const side = name.replace("margin-", "");
  const isPadded = name !== side || (/^(?:left|top)$/.test(name) && !(toPixels(style.get(`margin-${name}`)?.value ?? "") < 0));
  const padding = style.get(`padding-${side}`)?.value ?? "";
  // A percentage is of a container that can be narrow.
  const moved = shift + (isPadded && !(name === side && padding.endsWith("%")) ? paddingSize(padding) : 0);
  const size = isInline ? 0 : knownSize(style, /left|right/.test(name) ? "width" : "height");
  // Ordinary columns begin at different places, but a box that ends this far out is never in view.
  const isOut = moved + size <= -MIN_GAP && /left$/.test(name) && size > 0;
  // Sections are often pulled up over a part of the window.
  if (/v(?:w|h|i|b|min|max)$/.test(written)) return name === "margin-top" ? moved < -MAX_SCREEN : isFarAway(written) && (moved <= -least || isOut);
  if (isOut) return true;
  return moved <= -least && moved + size <= 0;
}

function isShiftedAway(style: Style, offset: string, axis: number): boolean {
  const size = knownSize(style, axis === 0 ? "width" : "height");
  return isFarAway(offset) && !(toPixels(offset) + size > 0);
}

/** Offsets of the translations in a transform, along the x (0) and the y axis (1). */
const shiftsOf = remembered((transform: string): [offset: string, axis: number][] =>
  transformParts(transform).flatMap(([name, list]): [string, number][] => {
    if (name === "translatey") return [[list.trim(), 1]];
    return /^translate(?:x|3d)?$/.test(name) ? list.trim().split(/[ ,]+/).slice(0, 2).map((offset, axis) => [offset, axis]) : [];
  }),
);

/** In pixels, 0 when it is not known. Text at the start of a wider box is out of view, even if its end is not. */
function knownSize(style: Style, name: string): number {
  const most = toPixels(style.get(`max-${name}`)?.value ?? "");
  return Math.min(toPixels(style.get(name)?.value ?? "") || 0, Number.isNaN(most) ? MAX_BOX : most, MAX_BOX);
}

/** Percentages are of a container taken to be 1,000 pixels wide. */
function paddingSize(value: string): number {
  return (value.endsWith("%") ? Number.parseFloat(value) * 10 : toPixels(value)) || 0;
}

/** Of an element at "left: 50%" with a negative margin, is some part on a desktop screen? */
function isOnScreen(style: Style): boolean {
  const left = (Number.parseFloat(style.get("left")?.value ?? "") / 100) * MAX_SCREEN;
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

/** Many elements share a value that takes time to read; a hostile page must not fill the memory with others. */
function remembered<T>(read: (value: string) => T): (value: string) => T {
  const known = new Map<string, T>();
  return (value) => {
    let result = known.get(value);
    if (result === undefined) {
      result = read(value);
      if (known.size < 1_000) known.set(value, result);
    }
    return result;
  };
}

const isScaledAway = remembered((transform: string): boolean => {
  for (const [name, list] of transformParts(transform)) {
    const values = list.split(/[ ,]+/).filter(Boolean).map(fraction);
    const isSmall = (value: number | undefined) => value !== undefined && value < MIN_SCALE;
    if (/^scale(?:x|y)?$/.test(name) && values.some(isSmall)) return true;
    if (name === "scale3d" && values.slice(0, 2).some(isSmall)) return true;
    if (/^rotate[xy]$/.test(name) && isTurnedAway(list)) return true;
    if (name === "matrix3d" && ((isSmall(values[0]) && isSmall(values[1])) || (isSmall(values[4]) && isSmall(values[5])))) return true;
    // matrix(a, b, c, d, …): an axis is lost when both of its factors are small.
    if (name === "matrix" && ((isSmall(values[0]) && isSmall(values[1])) || (isSmall(values[2]) && isSmall(values[3])))) return true;
  }
  return false;
});

/** Turned so that it is seen from the side. */
function isTurnedAway(angle: string): boolean {
  return Math.abs(Math.cos((toDegrees(angle.trim()) * Math.PI) / 180)) < MIN_SCALE / 2;
}

function toDegrees(angle: string): number {
  return Number.parseFloat(angle) * (angle.endsWith("turn") ? 360 : angle.endsWith("grad") ? 0.9 : angle.endsWith("rad") ? 180 / Math.PI : 1);
}

/** How much a transform shrinks or enlarges, where it is plainly written. */
const scaleOf = remembered((transform: string): number => {
  const factors = transformParts(transform).flatMap(([name, list]) => {
    const values = list.split(",", 16).map((factor) => fraction(factor.trim()));
    if (/^scale[xy]?$/.test(name)) return Math.min(...values);
    if (name === "scale3d") return Math.min(...values.slice(0, 2));
    if (/^rotate[xy]$/.test(name)) return isTurnedAway(list) ? 0 : 1;
    const [a = 1, b = 0, c = 0, d = 1] = name === "matrix3d" ? [values[0], values[1], values[4], values[5]] : values;
    return name.startsWith("matrix") ? Math.min(Math.hypot(a, b), Math.hypot(c, d)) : [];
  });
  return factors.reduce((product, factor) => product * (Number.isNaN(factor) ? 1 : factor), 1);
});

/** The color of text and of what is behind it; null when it cannot be known. */
interface Ink {
  text: Rgb | null;
  /** Transparent text over anything. */
  invisible: boolean;
  back: Rgb | null;
  /** A background clipped to the text, which shows through transparent letters; its color is null when it cannot be known. */
  clip: { color: Rgb | null } | null;
  /** Colors of an outline or a shadow, which show a text that has no color of its own. */
  outlines: readonly Rgb[];
  /** The page asks for the browser's dark colors. */
  isDark: boolean;
  /** The color of links. */
  link: Rgb;
  /** What moves the text itself out of view. */
  indentedBy: HiddenByStyle | null;
  /** The same for the blocks inside. An indent on an inline element does nothing to its own text. */
  indentsBlocks: HiddenByStyle | null;
  /** The visibility that hides the text, if any does. */
  hiddenBy: HiddenByStyle | null;
  /** What hides the box around it on this screen; nothing inside can undo that. */
  boxHiddenBy: HiddenByStyle | null;
  /** SVG text has an outline. */
  hasStroke: boolean;
  /** Products over the elements around the text. */
  opacity: number;
  scale: number;
  /** Pixels in a unit of the drawing, inside an <svg>. */
  unit: number;
  /** The main axis of the flex container, for its children. */
  flex: Flex;
  /** The children are flex or grid items. */
  isItem: boolean;
  /** Font size in pixels; null when it cannot be known. */
  size: number | null;
  /** What makes the font tiny, if anything does. */
  tinyBy: HiddenByStyle | null;
}

const BLACK: Rgb = [0, 0, 0];
const PAGE_INK: Ink = { text: BLACK, invisible: false, back: [255, 255, 255], link: [0, 0, 238], clip: null, outlines: [], isDark: false, indentedBy: null, indentsBlocks: null, hiddenBy: null, boxHiddenBy: null, hasStroke: false, opacity: 1, scale: 1, unit: 1, flex: null, isItem: false, size: 16, tinyBy: null };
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
  const get = (name: string) => style.get(name)?.value ?? "";
  // The children of an element without a box are items of the container around it.
  const isInline = layoutOf(style, { isItem: outer.isItem, layout: defaultLayout(el) }) === "inline";
  let ink: Ink = outer.isItem && get("display") !== "contents" ? { ...outer, flex: null, isItem: false } : outer;
  if (/flex|grid|box/.test(get("display"))) ink = { ...ink, isItem: true };
  if (get("display").includes("flex")) ink = { ...ink, flex: get("flex-direction").startsWith("column") ? "height" : "width" };
  const opacity = (fraction(get("opacity")) || 1) * filterOpacity(get("filter"));
  if (opacity < 1) ink = { ...ink, opacity: ink.opacity * opacity };
  const factors = get("scale").split(" ").map(fraction).filter((factor) => !Number.isNaN(factor));
  const scale = (isInline || isTextPart(el) ? 1 : scaleOf(get("transform")) * (factors.length > 0 ? Math.min(...factors) : 1)) * (fraction(get("zoom")) || 1);
  if (el.tagName === "svg") ink = { ...ink, unit: ink.unit * unitOfDrawing(el, style, isNamespaced(el.parent)) };
  if (scale !== 1) ink = isDrawn(el) ? { ...ink, unit: ink.unit * scale } : { ...ink, scale: ink.scale * scale };
  const scheme = declared(style.get("color-scheme"));
  if (scheme !== undefined) ink = { ...ink, isDark: isOnlyDark(scheme) };
  const visibility = declared(style.get("visibility"));
  if (visibility !== undefined) ink = { ...ink, hiddenBy: /^(?:hidden|collapse)$/.test(visibility) ? because(style, "visibility") : null };
  const indent = declared(style.get("text-indent"));
  if (indent !== undefined) ink = { ...ink, indentsBlocks: isFarAway(indent) ? because(style, "text-indent", "offscreen") : null };
  if (!isInline && ink.indentedBy !== ink.indentsBlocks) ink = { ...ink, indentedBy: ink.indentsBlocks };
  const writtenSize = style.get("font-size")?.value;
  const size = writtenSize === undefined && CONTROL_TAGS.has(el.tagName) ? CONTROL_SIZE : fontSize(writtenSize, outer.size);
  if (size !== outer.size || ink.unit !== outer.unit) {
    const isTiny = ink.unit === 1 ? size !== null && size <= 1 : (size ?? MAX_UNKNOWN_SIZE) * ink.unit <= MIN_DRAWN_SIZE;
    ink = { ...ink, size, tinyBy: isTiny ? because(style, "font-size") : null };
  }
  ink = { ...ink, outlines: outlinesOf(style, ink) };
  // SVG text is painted with fill, not color.
  if (el.tagName === "svg") ink = { ...ink, text: null, invisible: false, back: null, clip: null, hasStroke: false };
  if (el.tagName === "foreignObject") return { ...ink, invisible: false };
  if (el.namespace?.endsWith("/svg")) return paintSvg(ink, style);
  const isLink = el.tagName === "a" && el.attribs["href"] !== undefined;
  if (isLink) ink = { ...ink, text: outer.link, invisible: false };
  // Elements that browsers give a background.
  if (el.tagName === "mark") ink = { ...ink, text: BLACK, back: MARK_BACK, clip: null, invisible: false };
  if (el.tagName === "dialog" || el.attribs["popover"] !== undefined) {
    const { text, back } = ink.isDark ? DARK_PAGE_INK : PAGE_INK;
    ink = { ...ink, text, back, clip: null, invisible: false };
  }
  if (CONTROL_TAGS.has(el.tagName)) {
    const isButton = el.tagName === "button" || /^(?:button|submit|reset)$/i.test(el.attribs["type"] ?? "");
    ink = {
      ...ink,
      text: ink.isDark ? [255, 255, 255] : BLACK,
      back: ink.isDark ? (isButton ? DARK_BUTTON_BACK : DARK_FIELD_BACK) : isButton ? BUTTON_BACK : FIELD_BACK,
      invisible: false,
      clip: null,
      outlines: [],
    };
  }
  if (el.tagName === "body") ink = { ...ink, link: solid(legacyColor(el, "link"), ink.isDark) ?? ink.link };

  const background = style.get("background-color")?.value ?? (HAS_BACKGROUND.has(el.tagName) ? legacyColor(el, "bgcolor") : undefined);
  const image = style.get("background-image")?.value ?? (el.attribs["background"] !== undefined && HAS_BACKGROUND.has(el.tagName) ? "url(" : "");
  const isUnknown = /url\(|gradient\(|image|var\(/.test(image);
  if (isUnknown || (background !== undefined && background !== "currentcolor")) {
    const back = isUnknown ? null : paint(background ?? "", outer.back, ink.isDark);
    const isClipped = get("background-clip").includes("text");
    // What covers most of the background behind it also covers what is clipped to the text there.
    const clip = !isUnknown && (colorIn(background ?? "", ink.isDark)?.[3] ?? 0) < 0.5 ? outer.clip : null;
    ink = { ...ink, back: isClipped ? outer.back : back, clip: clip ?? (isClipped ? { color: back } : null) };
  }

  const fill = style.get("text-fill")?.value;
  const written = fill === undefined || fill === "currentcolor" ? style.get("color")?.value : fill;
  const attribute = el.tagName === "font" ? legacyColor(el, "color") : el.tagName === "body" ? legacyColor(el, "text") : undefined;
  const text = written ?? attribute;
  if (text !== undefined && /^(?:inherit|unset|currentcolor)$/.test(text)) ink = { ...ink, text: outer.text, invisible: outer.invisible };
  else if (text !== undefined && !text.startsWith("revert")) {
    const color = parseColor(text, ink.isDark);
    ink = { ...ink, text: color === null ? null : blend(color, ink.clip === null ? ink.back : ink.clip.color), invisible: color !== null && color[3] < MIN_OPACITY };
  }
  return background === "currentcolor" ? { ...ink, back: ink.text } : ink;
}

/** Its color is not compared with what is behind it, which can be any shape. */
function paintSvg(ink: Ink, style: Style): Ink {
  const [fill, opacity, stroke] = ["fill", "fill-opacity", "stroke"].map((name) => declared(style.get(name)));
  const hasStroke = stroke === undefined ? ink.hasStroke : stroke !== "none" && stroke !== "initial";
  if (fill === undefined && opacity === undefined) return { ...ink, hasStroke, invisible: ink.invisible && !hasStroke };
  const color = fill === undefined ? null : parseColor(fill, ink.isDark);
  const isEmpty = fill === "none" || (color !== null && color[3] < MIN_OPACITY) || fraction(opacity ?? "1") < MIN_OPACITY;
  return { ...ink, hasStroke, invisible: isEmpty && !hasStroke };
}

/** Thinner outlines, and shadows farther away, do not make a text readable. */
const MIN_STROKE = 0.5;
const MAX_SHADOWS = 10;

const VARIABLE = /\bvar\(/;

/** The lengths in a value whose other parts are in variables. */
function lengthsBesideVariables(value: string): string[] {
  return value.replace(/\bvar\(.*\)/s, " ").match(/(?<!\S)(?:thin|medium|thick|-?[\d.]+[a-z]*)(?!\S)/g) ?? [];
}

function isNear(offset: string): boolean {
  return Math.abs(toPixels(offset)) < MIN_OFFSET;
}

/** `size` is the font size, null when it is not known. */
function isStroke(width: string, size: number | null): boolean {
  const known = VARIABLE.test(width) ? lengthsBesideVariables(width)[0] ?? "medium" : width;
  if (/[\d.]em$/.test(known)) return Number.parseFloat(known) * (size ?? 16) >= MIN_STROKE;
  return /^[a-z]+$/.test(known) || toPixels(known) >= MIN_STROKE;
}

/** Colors of the shadows that are near the text. */
const nearShadows = remembered((shadows: string): (string | undefined)[] =>
  splitCss(shadows, ",")
    .slice(0, MAX_SHADOWS)
    .map((shadow) => (VARIABLE.test(shadow) ? { offsets: lengthsBesideVariables(shadow), color: shadow } : readShadow(shadow.trim())))
    .filter((shadow) => (shadow?.offsets ?? []).every(isNear))
    .map((shadow) => shadow?.color),
);

function outlinesOf(style: Style, outer: Ink): readonly Rgb[] {
  const [width, shadow] = [declared(style.get("text-stroke-width")), declared(style.get("text-shadow"))];
  if (width === undefined && shadow === undefined) return outer.outlines;
  const colors: (string | undefined)[] = [];
  if (width !== undefined && isStroke(width, outer.size)) colors.push(style.get("text-stroke-color")?.value);
  colors.push(...nearShadows(shadow ?? ""));
  // An unknown color counts as one that can be seen on any background.
  if (colors.some((color) => color !== undefined && VARIABLE.test(color))) colors.push("#000", "#fff");
  return colors.map((color) => (color === undefined ? null : parseColor(color, outer.isDark))).flatMap((color) => (color === null || color[3] < 0.5 ? [] : [[color[0], color[1], color[2]] as Rgb]));
}

function solid(value: string | undefined, isDark: boolean): Rgb | null {
  const color = value === undefined ? null : parseColor(value, isDark);
  return color === null ? null : [color[0], color[1], color[2]];
}

/** A color in an old attribute, as "#rrggbb" or a name: browsers make a color of nearly any text (HTML, "rules for parsing a legacy color value"). */
function legacyColor(el: DomElement, name: string): string | undefined {
  const written = el.attribs[name]?.trim().slice(0, 129).toLowerCase() ?? "";
  if (written === "" || written === "transparent") return undefined;
  if (/^[a-z]+$/.test(written) && written !== "currentcolor" && parseColor(written) !== null) return written;
  if (/^#[\da-f]{3}$/.test(written)) return written;
  const digits = written.replace(/[\u{10000}-\u{10ffff}]/gu, "00").slice(0, 128).replace(/^#/, "").replace(/[^\da-f]/g, "0");
  const size = Math.max(1, Math.ceil(digits.length / 3));
  let parts = [0, 1, 2].map((index) => digits.padEnd(3 * size, "0").slice(index * size, (index + 1) * size).slice(-8));
  while ((parts[0]?.length ?? 0) > 2 && parts.every((part) => part.startsWith("0"))) parts = parts.map((part) => part.slice(1));
  return `#${parts.map((part) => part.slice(0, 2).padStart(2, "0")).join("")}`;
}
/** Elements whose bgcolor and background attributes browsers heed. */
const HAS_BACKGROUND = new Set(["body", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "marquee"]);

/** A value that is not simply the parent's. */
function declared(style: StyleValue | undefined): string | undefined {
  if (style === undefined || /^(?:inherit|unset|currentcolor|revert|revert-layer)$/.test(style.value)) return undefined;
  return style.value;
}

const [colorInLight, colorInDark] = [false, true].map((isDark) =>
  remembered((value: string): Rgba | null => parseColor(value, isDark) ?? (/\bvar\(/.test(value) ? [] : splitWords(value)).slice(0, 12).map((word) => parseColor(word, isDark)).find((color) => color !== null) ?? null),
) as [(value: string) => Rgba | null, (value: string) => Rgba | null];

/** A shorthand holds the color among other words. The colors around a var() may be fallbacks that are not used. */
function colorIn(value: string, isDark: boolean): Rgba | null {
  return isDark ? colorInDark(value) : colorInLight(value);
}

function paint(value: string, behind: Rgb | null, isDark: boolean): Rgb | null {
  if (/^(?:none|initial|inherit|unset|revert|revert-layer|0 0|0)$/.test(value)) return behind;
  const color = colorIn(value, isDark);
  return color === null ? null : blend(color, behind);
}

function blend([r, g, b, alpha]: Rgba, behind: Rgb | null): Rgb | null {
  if (alpha >= 1) return [r, g, b];
  if (alpha <= 0) return behind;
  if (behind === null) return null;
  const mix = (over: number, under: number) => over * alpha + under * (1 - alpha);
  return [mix(r, behind[0]), mix(g, behind[1]), mix(b, behind[2])];
}

/**
 * Pixels in a unit of what is inside: an <svg> fits its viewBox into its own
 * size. Text is only taken to be enlarged where that is plain.
 */
function unitOfDrawing(el: DomElement, style: Style, isNested: boolean): number {
  const viewBox = VIEW_BOX.exec(shortAttribute(el, "viewBox") ?? "");
  const [width = 0, height = 0] = viewBox?.slice(1).map(Number) ?? [];
  // Browsers ignore a viewBox with a negative size, and draw nothing in one of no size.
  if (viewBox === null) return shortAttribute(el, "viewBox") === TOO_LONG ? 0 : 1;
  if ( !(width >= 0) || !(height >= 0)) return 1;
  if (width === 0 || height === 0) return 0;
  const units = [drawnSize(el, style, "width") / width, drawnSize(el, style, "height") / height].filter((unit) => !Number.isNaN(unit));
  // Without a size of its own, it is as wide as what it is in.
  const unit = units.length > 0 ? Math.min(...units) : ASSUMED_WIDTH / width;
  // In another drawing, sizes that are not plain are shares of its units.
  const isPlain = units.length > 0 && !["width", "height"].some((name) => (style.get(name)?.value ?? shortAttribute(el, name) ?? "").endsWith("%"));
  return isNested && !isPlain ? Math.min(unit, 1) : unit;
}
const VIEW_BOX = /^\s*[+-]?[\d.]+(?:e[+-]?\d+)?(?:\s*,\s*|\s+)[+-]?[\d.]+(?:e[+-]?\d+)?(?:\s*,\s*|\s+)([+-]?[\d.]+(?:e[+-]?\d+)?)(?:\s*,\s*|\s+)([+-]?[\d.]+(?:e[+-]?\d+)?)\s*$/i;

/** Of an <svg>, in pixels; NaN when it is not known. */
function drawnSize(el: DomElement, style: Style, name: "width" | "height"): number {
  const read = (value: string | undefined) => (value === undefined ? Number.NaN : value === TOO_LONG ? 0 : value.endsWith("%") && name === "width" ? Number.parseFloat(value) * (ASSUMED_WIDTH / 100) : toPixels(value));
  let size = read(style.get(name)?.value ?? shortAttribute(el, name)?.toLowerCase());
  const [least, most] = [read(style.get(`min-${name}`)?.value), read(style.get(`max-${name}`)?.value)];
  if (!Number.isNaN(most)) size = Number.isNaN(size) ? most : Math.min(size, most);
  return Number.isNaN(least) || Number.isNaN(size) ? size : Math.max(size, least);
}
const ASSUMED_WIDTH = 1_000;
/** Pixels, for text that a drawing shrinks. */
const MIN_DRAWN_SIZE = 1.6;
/** A font size that cannot be resolved may be as large as this. */
const MAX_UNKNOWN_SIZE = 200;

function isUnseen({ text, invisible, back, clip, hiddenBy, boxHiddenBy, indentedBy, tinyBy, opacity, scale, outlines }: Ink): boolean {
  if (opacity < MIN_OPACITY || scale < MIN_SCALE) return true;
  if (boxHiddenBy !== null || hiddenBy !== null || indentedBy !== null || tinyBy !== null) return true;
  if (outlines.some((color) => back === null || contrast(color, back) >= MIN_CONTRAST)) return false;
  const color = invisible ? clip?.color : text;
  if (color === undefined) return true;
  return color !== null && back !== null && contrast(color, back) < MIN_CONTRAST;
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
