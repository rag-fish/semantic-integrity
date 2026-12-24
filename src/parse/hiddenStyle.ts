import type { Style, StylesOf, StyleValue } from "./cssCascade.js";
import { parseColor, type Rgb, type Rgba } from "./cssColor.js";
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
  /** Elements whose own text has the color of what is behind it, on every screen. */
  sameColor: Set<DomElement>;
}

const MIN_OPACITY = 0.1;
const MIN_SCALE = 0.1;
/** WCAG contrast ratio: 1 is the same color, 21 is black on white. */
const MIN_CONTRAST = 1.1;

/** `elements` in document order: a parent is judged before its children. */
export function judgeStyles(elements: DomElement[], stylesOf: StylesOf): StyleVerdicts {
  const hidden = new Map<DomElement, HiddenByStyle>();
  const sameColor = new Set<DomElement>();
  const inksOf = new Map<unknown, readonly Ink[]>();
  for (const el of elements) {
    const styles = stylesOf(el);
    const reasons = styles.map(hiddenReason);
    const reason = reasons[0];
    if (reason && reasons.every((r) => r !== null)) hidden.set(el, reason);

    const outer = inksOf.get(el.parent);
    const inks = styles.map((style, screen) => inkOf(el, style, outer?.[screen] ?? PAGE_INK));
    inksOf.set(el, inks);
    if (inks.every(isUnreadable)) sameColor.add(el);
  }
  return { hidden, sameColor };
}

function hiddenReason(style: Style): HiddenByStyle | null {
  const get = (name: string) => style.get(name)?.value ?? "";
  const because = (name: string, kind?: StyleKind): HiddenByStyle => {
    const selector = style.get(name)?.selector ?? null;
    return { kind: kind ?? (selector === null ? "hidden" : "css-hidden"), selector };
  };
  if (get("display") === "none") return because("display");
  if (/^(?:hidden|collapse)$/.test(get("visibility"))) return because("visibility");
  if (get("content-visibility") === "hidden") return because("content-visibility");
  if (get("opacity").startsWith("-") || fraction(get("opacity")) < MIN_OPACITY) return because("opacity");
  if (isTinyFont(get("font-size"))) return because("font-size");
  if (isScaledAway(get("transform"))) return because("transform");
  if (get("scale").split(" ").some((factor) => fraction(factor) < MIN_SCALE)) return because("scale");

  const clipped = /^rect\(/.test(get("clip")) ? "clip" : /^inset\(/.test(get("clip-path")) ? "clip-path" : null;
  const onePixel = get("width") === "1px" || get("height") === "1px";
  if (clipped !== null && onePixel && /^(?:absolute|fixed)$/.test(get("position"))) return because(clipped, "sr-only");
  if (/^rect\( ?0/.test(get("clip"))) return because("clip", "offscreen");
  if (/^inset\( ?(?:[5-9]\d|100)%/.test(get("clip-path"))) return because("clip-path", "offscreen");

  const collapsed = ["height", "max-height"].find((name) => /^0[a-z%]*$/.test(get(name)));
  if (collapsed !== undefined && get("overflow").includes("hidden")) return because(collapsed);
  const moved = ["left", "top", "right", "text-indent", "margin-left"].find((name) => /^-\d{3,}/.test(get(name)));
  return moved === undefined ? null : because(moved, "offscreen");
}

/** "0.05" and "5%" → 0.05; NaN, which compares as neither small nor large, for anything else. */
function fraction(value: string): number {
  if (!/^[+-]?[\d.]+(?:e[+-]?\d+)?%?$/.test(value)) return Number.NaN;
  return Math.abs(Number.parseFloat(value)) / (value.endsWith("%") ? 100 : 1);
}

function isTinyFont(value: string): boolean {
  const [, size, unit = ""] = /^([\d.]+)([a-z]+|%)?$/.exec(value) ?? [];
  if (size === undefined) return false;
  // Relative to a font of 16 px.
  const pixels = Number(size) * (unit === "%" ? 0.16 : unit === "em" || unit === "rem" ? 16 : unit === "pt" ? 4 / 3 : 1);
  return pixels <= 1 && !/^v|^cq/.test(unit);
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
}

const BLACK: Rgb = [0, 0, 0];
const PAGE_INK: Ink = { text: BLACK, invisible: false, back: [255, 255, 255] };
/** Browser defaults that do not inherit from the page. */
const LINK: Rgb = [0, 0, 238];
const CONTROL: Pick<Ink, "text" | "back"> = { text: BLACK, back: [239, 239, 239] };
const CONTROL_TAGS = new Set(["button", "input", "select", "textarea"]);

function inkOf(el: DomElement, style: Style, outer: Ink): Ink {
  // SVG text is painted with fill, not color.
  if (el.tagName === "svg") return { text: null, invisible: false, back: null };
  let ink: Ink = outer;
  if (el.tagName === "a" && el.attribs["href"] !== undefined) ink = { ...outer, text: LINK, invisible: false };
  if (CONTROL_TAGS.has(el.tagName)) ink = { ...CONTROL, invisible: false };

  const back = declared(style.get("background-color")) ?? legacyColor(el.attribs["bgcolor"]);
  const image = style.get("background-image")?.value ?? (el.attribs["background"] === undefined ? "" : "url(");
  if (/url\(|gradient\(|image|var\(/.test(image)) ink = { ...ink, back: null };
  else if (back !== undefined) ink = { ...ink, back: paint(back, ink.back) };

  const text = declared(style.get("text-fill")) ?? declared(style.get("color")) ?? (el.tagName === "font" ? legacyColor(el.attribs["color"]) : undefined);
  if (text !== undefined) {
    const color = parseColor(text);
    // Transparent text over a background clipped to it is how gradient text is drawn.
    const isGradientText = style.get("background-clip")?.value.includes("text") === true;
    ink = { ...ink, text: color === null || isGradientText ? null : blend(color, ink.back), invisible: color !== null && color[3] < MIN_OPACITY && !isGradientText };
  }
  return ink;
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
  if (/^(?:none|initial|0 0|0)$/.test(value)) return behind;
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

function isUnreadable({ text, invisible, back }: Ink): boolean {
  if (invisible) return true;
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
