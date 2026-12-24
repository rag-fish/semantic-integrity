import { parseColor, type Rgb, type Rgba } from "./cssColor.js";
import type { AnimationEnd, Style, Styles, StyleValue } from "./cssCascade.js";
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
   * Elements whose own text is not seen on any screen, for its color or its
   * visibility. Elements inside them may still be seen.
   */
  textHidden: Map<DomElement, HiddenByStyle>;
}

const MIN_OPACITY = 0.1;
const MIN_SCALE = 0.1;
/** WCAG contrast ratio: 1 is the same color, 21 is black on white. */
const MIN_CONTRAST = 1.1;
/** An element moved this many pixels away is off a phone screen; less is ordinary layout. */
const MIN_OFFSET = 300;

/** `elements` in document order: a parent is judged before its children. */
export function judgeStyles(elements: DomElement[], { stylesOf, animations }: Styles): StyleVerdicts {
  const hidden = new Map<DomElement, HiddenByStyle>();
  const textHidden = new Map<DomElement, HiddenByStyle>();
  const inksOf = new Map<unknown, readonly Ink[]>();
  /** Elements with the same rules share their styles, so most verdicts are known already. */
  const verdicts = new Map<Style, HiddenByStyle | null>();
  const verdictOn = (style: Style): HiddenByStyle | null => {
    let verdict = verdicts.get(style);
    if (verdict === undefined) verdicts.set(style, (verdict = hiddenReason(style, animations)));
    return verdict;
  };
  for (const el of elements) {
    const screens = stylesOf(el);
    const reason = firstOf(screens[0] ?? [], verdictOn);
    if (reason !== null && screens.every((styles) => styles.some((style) => verdictOn(style) !== null))) hidden.set(el, reason);

    const outer = inksOf.get(el.parent);
    const inks = screens.map((styles, screen) => {
      const possible = styles.map((style) => inkOf(el, style, outer?.[screen] ?? PAGE_INK));
      return possible.find(isUnseen) ?? possible[0] ?? PAGE_INK;
    });
    inksOf.set(el, inks);
    if (inks.every(isUnseen)) textHidden.set(el, inks[0]?.hiddenBy ?? inks[0]?.tinyBy ?? { kind: "hidden", selector: null });
  }
  return { hidden, textHidden };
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

function hiddenReason(style: Style, animations: Styles["animations"]): HiddenByStyle | null {
  if (style.size === 0) return null;
  const get = (name: string) => style.get(name)?.value ?? "";
  if (get("display") === "none") return because(style, "display");
  if (get("content-visibility") === "hidden") return because(style, "content-visibility");

  const { shows: revealed, hides } = lastingAnimation(style, animations);
  if (hides.has("opacity") || hides.has("visibility")) return because(style, style.has("animation") ? "animation" : "animation-name");
  if (/(?:^| )opacity\( ?(?:0(?:\.0\d*)?|\.0\d*)%? ?\)/.test(get("filter"))) return because(style, "filter");
  if (!revealed.has("opacity") && (get("opacity").startsWith("-") || fraction(get("opacity")) < MIN_OPACITY)) return because(style, "opacity");
  if (!revealed.has("transform") && isScaledAway(get("transform"))) return because(style, "transform");
  if (!revealed.has("scale") && get("scale").split(" ").some((factor) => fraction(factor) < MIN_SCALE)) return because(style, "scale");

  const isPlaced = /^(?:absolute|fixed)$/.test(get("position"));
  const clipped = /^rect\(/.test(get("clip")) && isPlaced ? "clip" : /^inset\(/.test(get("clip-path")) ? "clip-path" : null;
  if (clipped !== null && isPlaced && (get("width") === "1px" || get("height") === "1px")) return because(style, clipped, "sr-only");
  if (isPlaced && /^rect\( ?0(?:px)?[ ,]+0(?:px)?[ ,]+0(?:px)?[ ,]+0(?:px)? ?\)/.test(get("clip"))) return because(style, "clip", "offscreen");
  if (/^circle\( ?0(?:px|%)?[ )]/.test(get("clip-path"))) return because(style, "clip-path");
  if (/^inset\( ?(?:[5-9]\d|\d{3,})(?:\.\d+)?% ?\)/.test(get("clip-path"))) return because(style, "clip-path", "offscreen");

  const collapsed = ["height", "max-height", "width", "max-width"].find((name) => /^0(?:\.0+)?(?:[a-z]+|%)?$/.test(get(name)));
  if (collapsed !== undefined && /hidden|clip/.test(get("overflow"))) return because(style, collapsed);

  const isPositioned = isPlaced || get("position") === "relative";
  const moved = ["left", "top", "right"].find((name) => isPositioned && isFarAway(get(name)));
  if (moved !== undefined) return because(style, moved, "offscreen");
  if (isFarAway(get("text-indent"))) return because(style, "text-indent", "offscreen");
  // "left: 50%; margin-left: -400px" centers a wide element.
  if (/^\d+(?:\.\d+)?%$/.test(get("left"))) return null;
  if (isFarAway(get("margin-left"))) return because(style, "margin-left", "offscreen");
  if (get("translate").split(" ").some(isFarAway)) return because(style, "translate", "offscreen");
  const shifts = [...get("transform").matchAll(/translate(?:x|y|3d)?\(([^()]*)\)/g)].flatMap(([, list = ""]) => list.split(/[ ,]+/));
  return shifts.some(isFarAway) ? because(style, "transform", "offscreen") : null;
}

/** What an animation changes for good soon after the page loads, as reveal effects do. */
function lastingAnimation(style: Style, animations: Styles["animations"]): AnimationEnd {
  const text = [...style].filter(([name]) => name.startsWith("animation")).map(([, { value }]) => value).join(" ");
  if (text === "" || !/\b(?:forwards|both)\b/.test(text) || /\b(?:reverse|alternate|paused)\b|(?:^| )\d{2,}(?:\.\d+)?s\b|\b\d{5,}ms\b/.test(text)) return NOTHING;
  return text.split(/[ ,]+/).map((word) => animations.get(word)).find((end) => end !== undefined) ?? NOTHING;
}
const NOTHING: AnimationEnd = { shows: new Set(), hides: new Set() };

/** Percentages depend on the element's container, so they are not judged. */
function isFarAway(value: string): boolean {
  const [, size, unit = ""] = /^-([\d.]+)([a-z]*)$/.exec(value) ?? [];
  if (size === undefined) return false;
  if (/^[sld]?v/.test(unit)) return Number(size) >= 100;
  return Number(size) * (/^r?em$/.test(unit) ? 16 : 1) >= MIN_OFFSET;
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
  const factor = { px: 1, rem: 16, pt: 4 / 3, pc: 16, in: 96, cm: 37.8, mm: 3.78, q: 0.945 }[unit];
  return factor === undefined ? null : size * factor;
}

function isScaledAway(transform: string): boolean {
  for (const [, name = "", list = ""] of transform.matchAll(/([a-z0-9]+)\(([^()]*)\)/g)) {
    const values = list.split(/[ ,]+/).filter(Boolean).map(fraction);
    const isSmall = (value: number | undefined) => value !== undefined && value < MIN_SCALE;
    if (/^scale(?:x|y)?$/.test(name) && values.some(isSmall)) return true;
    if (name === "scale3d" && values.slice(0, 2).some(isSmall)) return true;
    // matrix(a, b, c, d, …): an axis is lost when both of its factors are small.
    if (name === "matrix" && ((isSmall(values[0]) && isSmall(values[1])) || (isSmall(values[2]) && isSmall(values[3])))) return true;
  }
  return false;
}

/** The color of text and of what is behind it; null when it cannot be known. */
interface Ink {
  text: Rgb | null;
  /** Transparent text over anything. */
  invisible: boolean;
  back: Rgb | null;
  /** The color of links. */
  link: Rgb;
  /** The visibility that hides the text, if any does. */
  hiddenBy: HiddenByStyle | null;
  /** Font size in pixels; null when it cannot be known. */
  size: number | null;
  /** What makes the font tiny, if anything does. */
  tinyBy: HiddenByStyle | null;
}

const BLACK: Rgb = [0, 0, 0];
const PAGE_INK: Ink = { text: BLACK, invisible: false, back: [255, 255, 255], link: [0, 0, 238], hiddenBy: null, size: 16, tinyBy: null };
/** Browser defaults that do not inherit from the page. */
const CONTROL: Pick<Ink, "text" | "back"> = { text: BLACK, back: [239, 239, 239] };
const CONTROL_TAGS = new Set(["button", "input", "select", "textarea"]);

function inkOf(el: DomElement, style: Style, outer: Ink): Ink {
  let ink: Ink = outer;
  const visibility = declared(style.get("visibility"));
  if (visibility !== undefined) ink = { ...ink, hiddenBy: /^(?:hidden|collapse)$/.test(visibility) ? because(style, "visibility") : null };
  const size = fontSize(style.get("font-size")?.value, outer.size);
  if (size !== outer.size) ink = { ...ink, size, tinyBy: size !== null && size <= 1 ? because(style, "font-size") : null };
  // SVG text is painted with fill, not color.
  if (el.tagName === "svg") return { ...ink, text: null, invisible: false, back: null };
  const isLink = el.tagName === "a" && el.attribs["href"] !== undefined;
  if (isLink) ink = { ...ink, text: outer.link, invisible: false };
  if (CONTROL_TAGS.has(el.tagName)) ink = { ...ink, ...CONTROL, invisible: false };
  if (el.tagName === "body") ink = { ...ink, link: solid(legacyColor(el.attribs["link"])) ?? ink.link };

  const background = style.get("background-color")?.value ?? legacyColor(el.attribs["bgcolor"]);
  const image = style.get("background-image")?.value ?? (el.attribs["background"] === undefined ? "" : "url(");
  if (/url\(|gradient\(|image|var\(/.test(image)) ink = { ...ink, back: null };
  else if (background !== undefined && background !== "currentcolor") ink = { ...ink, back: paint(background, ink.back) };

  const fill = style.get("text-fill")?.value;
  const written = fill === undefined || fill === "currentcolor" ? style.get("color")?.value : fill;
  const attribute = el.tagName === "font" ? el.attribs["color"] : el.tagName === "body" ? el.attribs["text"] : undefined;
  const text = written ?? legacyColor(attribute);
  if (text !== undefined && /^(?:inherit|unset|currentcolor)$/.test(text)) ink = { ...ink, text: outer.text, invisible: outer.invisible };
  else if (text !== undefined && !text.startsWith("revert")) {
    const color = parseColor(text);
    // Transparent text over a background clipped to it is how gradient text is drawn.
    const isGradientText = style.get("background-clip")?.value.includes("text") === true;
    ink = { ...ink, text: color === null || isGradientText ? null : blend(color, ink.back), invisible: color !== null && color[3] < MIN_OPACITY && !isGradientText };
  }
  return background === "currentcolor" ? { ...ink, back: ink.text } : ink;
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
  const color = parseColor(value) ?? splitWords(value).map(parseColor).find((c) => c !== null) ?? null;
  return color === null ? null : blend(color, behind);
}

function splitWords(value: string): string[] {
  return value.match(/[a-z]+\([^()]*\)|\S+/g)?.slice(0, 12) ?? [];
}

function blend([r, g, b, alpha]: Rgba, behind: Rgb | null): Rgb | null {
  if (alpha >= 1) return [r, g, b];
  if (behind === null) return null;
  const mix = (over: number, under: number) => over * alpha + under * (1 - alpha);
  return [mix(r, behind[0]), mix(g, behind[1]), mix(b, behind[2])];
}

function isUnseen({ text, invisible, back, hiddenBy, tinyBy }: Ink): boolean {
  if (invisible || hiddenBy !== null || tinyBy !== null) return true;
  if (text === null || back === null) return false;
  const [light, dark] = [luminance(text), luminance(back)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05) < MIN_CONTRAST;
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
