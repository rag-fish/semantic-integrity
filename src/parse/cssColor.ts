import { splitCss } from "./cssSyntax.js";

export type Rgb = readonly [number, number, number];
/** Red, green and blue from 0 to 255, alpha from 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** A page has few colors on many elements; a hostile one must not fill the memory. */
const MAX_KNOWN = 2_000;
const known = new Map<string, Rgba | null>();

/** The color as sRGB; null when it is not one, or depends on more than its text. */
export function parseColor(value: string): Rgba | null {
  let color = known.get(value);
  if (color === undefined) {
    color = readColor(value);
    if (known.size < MAX_KNOWN && value.length < 50) known.set(value, color);
  }
  return color;
}

function readColor(value: string): Rgba | null {
  const source = value.trim().toLowerCase();
  if (source === "transparent") return [0, 0, 0, 0];
  if (source === "initial") return [0, 0, 0, 1];
  const hex = NAMED_COLORS.get(source) ?? /^#([\da-f]{3,8})$/.exec(source)?.[1];
  if (hex !== undefined) return fromHex(hex);
  if (source.startsWith("light-dark(") && source.endsWith(")")) {
    const [light = "", dark = "", ...others] = splitCss(source.slice(11, -1), ",");
    return others.length === 0 && isColor(dark) ? readColor(light) : null;
  }
  const [, name = "", list = ""] = /^(rgba?|hsla?|hwb|(?:ok)?lab|(?:ok)?lch|color)\(([^()]*)\)$/.exec(source) ?? [];
  const [, named = "", args = ""] = name === "color" ? (/^\s*([a-z][\w-]*)\s(.*)$/.exec(list) ?? []) : ["", name.replace(/^(rgb|hsl)a$/, "$1"), list];
  const read = READERS[named];
  const parts = read === undefined ? null : readArguments(named, args.trim());
  if (read === undefined || parts === null) return null;
  /** `whole` is what 100% stands for. */
  const at = (index: number, whole: number) => {
    const part = parts[index] ?? "none";
    const number = part === "none" ? 0 : Number.parseFloat(part);
    return part.endsWith("%") ? (number / 100) * whole : part.endsWith("turn") ? number * 360 : /[^g]rad$/.test(part) ? number * 57.3 : part.endsWith("grad") ? number * 0.9 : number;
  };
  const [r, g, b] = read(at).map((channel) => Math.min(255, Math.max(0, channel))) as [number, number, number];
  return [r, g, b, parts.length === 4 ? Math.min(1, Math.max(0, at(3, 1))) : 1];
}

const NUMBER = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?";
const PLAIN = new RegExp(`^(?:none|${NUMBER}%?)$`);
const HUE = new RegExp(`^(?:none|${NUMBER}(?:deg|turn|rad|grad)?)$`);
const HUE_AT: Readonly<Record<string, number>> = { hsl: 0, hwb: 0, lch: 2, oklch: 2 };

/** The channels and the alpha; null when browsers reject them, for example with commas in only some places. */
function readArguments(space: string, args: string): string[] | null {
  const hasCommas = args.includes(",");
  const [channels = "", alpha, ...others] = hasCommas ? [args] : args.split("/");
  const parts = channels.trim().split(hasCommas ? /\s*,\s*/ : /\s+/);
  if (alpha !== undefined) parts.push(alpha.trim());
  if (others.length > 0 || parts.length !== (alpha === undefined ? 3 : 4) && !(hasCommas && parts.length === 4)) return null;
  if (!parts.every((part, index) => (index === HUE_AT[space] ? HUE : PLAIN).test(part))) return null;
  if (!hasCommas) return parts;
  const [first = "", second = "", third = ""] = parts.map((part) => (part === "none" ? "none" : part.endsWith("%") ? "%" : ""));
  const isValid = space === "rgb" ? first === second && second === third : space === "hsl" && second === "%" && third === "%";
  return isValid && !parts.includes("none") ? parts : null;
}

const MIX = /^color-mix\(in (?:srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|lab|oklab|xyz|xyz-d50|xyz-d65|(?:hsl|hwb|lch|oklch)(?: (?:shorter|longer|increasing|decreasing) hue)?)$/;
const RELATIVE = /^(?:rgba?|hsla?|hwb|(?:ok)?lab|(?:ok)?lch)\(from (.+?)((?: (?:[a-z]|none|alpha|[+-]?[\d.]+%?)){3})(?: ?\/ ?(?:alpha|none|[\d.]+%?))?\)$/;
const OTHER_SPACE = new RegExp(`^color\\((?:a98-rgb|prophoto-rgb|rec2020|xyz|xyz-d50|xyz-d65)(?: (?:none|${NUMBER}%?)){3}(?: ?/ ?${NUMBER}%?)?\\)$`);

/** Would browsers accept it? Also true for mixes and relative colors, which are not computed here. */
export function isColor(value: string, depth = 0): boolean {
  if (parseColor(value) !== null || value === "currentcolor" || OTHER_SPACE.test(value)) return true;
  if (depth > 4) return false;
  const from = RELATIVE.exec(value)?.[1];
  if (from !== undefined) return isColor(from, depth + 1);
  const [mix = "", ...colors] = splitCss(value.slice(0, 1_000).replace(/^color-mix\(/, "color-mix\\(").replace(/\)$/, ""), ",");
  return MIX.test(mix.replace("\\", "")) && value.endsWith(")") && colors.length === 2 && colors.every((color) => isColor(color.replace(/ [\d.]+%$|^[\d.]+% /, ""), depth + 1));
}

type Reader = (at: (index: number, whole: number) => number) => Rgb;

const READERS: Readonly<Record<string, Reader>> = {
  rgb: (at) => [at(0, 255), at(1, 255), at(2, 255)],
  hsl: (at) => fromHsl(at(0, 360), percent(at(1, 100)), percent(at(2, 100))),
  hwb: (at) => {
    const [white, black] = [percent(at(1, 100)), percent(at(2, 100))];
    if (white + black >= 1) return gray(white / (white + black));
    return fromHsl(at(0, 360), 1, 0.5).map((channel) => channel * (1 - white - black) + white * 255) as unknown as Rgb;
  },
  lab: (at) => fromLab(at(0, 100), at(1, 125), at(2, 125)),
  lch: (at) => fromLab(at(0, 100), ...polar(at(1, 150), at(2, 360))),
  oklab: (at) => fromOklab(at(0, 1), at(1, 0.4), at(2, 0.4)),
  oklch: (at) => fromOklab(at(0, 1), ...polar(at(1, 0.4), at(2, 360))),
  srgb: (at) => [at(0, 1) * 255, at(1, 1) * 255, at(2, 1) * 255],
  // Close enough to compare a text with its background.
  "display-p3": (at) => [at(0, 1) * 255, at(1, 1) * 255, at(2, 1) * 255],
  "srgb-linear": (at) => [toSrgb(at(0, 1)), toSrgb(at(1, 1)), toSrgb(at(2, 1))],
};

function percent(value: number): number {
  return Math.min(1, Math.max(0, value / 100));
}

function gray(share: number): Rgb {
  return [share * 255, share * 255, share * 255];
}

function polar(chroma: number, hue: number): [number, number] {
  return [chroma * Math.cos((hue * Math.PI) / 180), chroma * Math.sin((hue * Math.PI) / 180)];
}

function toSrgb(linear: number): number {
  return 255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);
}

/** CIE Lab (D50) to sRGB, by the matrices of CSS Color 4. */
function fromLab(lightness: number, a: number, b: number): Rgb {
  const fy = (Math.min(100, Math.max(0, lightness)) + 16) / 116;
  const cube = (f: number) => (f ** 3 > 216 / 24389 ? f ** 3 : (116 * f - 16) / (24389 / 27));
  const [x, y, z] = [0.96422 * cube(fy + a / 500), cube(fy), 0.82521 * cube(fy - b / 200)];
  return [
    toSrgb(3.1341 * x - 1.6174 * y - 0.4906 * z),
    toSrgb(-0.9788 * x + 1.9163 * y + 0.0335 * z),
    toSrgb(0.0719 * x - 0.229 * y + 1.4052 * z),
  ];
}

function fromOklab(lightness: number, a: number, b: number): Rgb {
  const light = Math.min(1, Math.max(0, lightness));
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function fromHex(digits: string): Rgba | null {
  if (digits.length === 5 || digits.length === 7) return null;
  const pairs = digits.length < 6 ? Array.from(digits, (digit) => digit + digit) : (digits.match(/../g) ?? []);
  const [r = 0, g = 0, b = 0, alpha = 255] = pairs.map((pair) => Number.parseInt(pair, 16));
  return [r, g, b, alpha / 255];
}

function fromHsl(hue: number, saturation: number, lightness: number): Rgb {
  const channel = (offset: number) => {
    const k = (offset + (((hue % 360) + 360) % 360) / 30) % 12;
    return 255 * (lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

const NAMED_COLORS: ReadonlyMap<string, string> = new Map(
  (
    "aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 " +
    "blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 " +
    "chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b " +
    "darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f " +
    "darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f " +
    "darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 " +
    "dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff " +
    "gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 " +
    "indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd " +
    "lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 " +
    "lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 " +
    "lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 " +
    "mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee " +
    "mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 " +
    "moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 " +
    "orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 " +
    "peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f " +
    "royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 " +
    "skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c " +
    "teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 " +
    "yellow ffff00 yellowgreen 9acd32 " +
    // System colors, in a light color scheme.
    "canvas ffffff canvastext 000000 linktext 0000ee visitedtext 551a8b activetext ff0000 buttonface efefef buttontext 000000 " +
    "buttonborder 000000 field ffffff fieldtext 000000 highlight b5d5ff highlighttext 000000 mark ffff00 marktext 000000 graytext 808080 " +
    "window ffffff windowtext 000000"
  )
    .match(/[a-z]+ [\da-f]{6}/g)
    ?.map((entry) => entry.split(" ") as [string, string]),
);
