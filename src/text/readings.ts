/**
 * How a language model is likely to read a text, for pattern matching only.
 *
 * Full-width letters, half-width kana and zero-width characters look or read
 * the same as plain text but defeat a regular expression. A Reading undoes
 * them and remembers where every character came from, so that evidence is
 * always quoted from the original text, never from the normalized one.
 */
export interface Reading {
  text: string;
  /** Offsets in the original text covered by `length` characters at `index` of this reading. */
  sourceRange(index: number, length: number): { start: number; end: number };
}

/**
 * Marks the end of a block element or JSON string in text to be scanned. It is
 * whitespace, so it reads as a space everywhere else.
 */
export const TEXT_BREAK = "\u2029";
/** A tag in a string, with its name, or a comment without words, as frameworks leave them. */
export const TAG = /<\/?([a-z][a-z\d-]*)(?![a-z\d-])[^<>]*>|<!--[^<>a-z\d\u0080-\uffff]*>/gi;
/** Of the names, the semicolon can be missing after the old ones. */
export const ENTITY = /&(?:#x0*([\da-f]{1,6});?|#0*(\d{1,7});?|(amp|lt|gt|quot|nbsp|laquo|raquo|middot|copy|reg|shy)(?![a-z\d=]);?|([a-z]{2,8}|frac(?:12|14|34)|sup[123]|there4);)/i;
const ENTITIES = new RegExp(ENTITY.source, "gi");
/** The names of U+00A0 to U+00FF, in order. */
const LATIN_1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
/** The other names of HTML 4. */
const HTML_4 =
  "OElig:Œ oelig:œ Scaron:Š scaron:š Yuml:Ÿ fnof:ƒ circ:ˆ tilde:˜ Alpha:Α Beta:Β Gamma:Γ Delta:Δ Epsilon:Ε Zeta:Ζ Eta:Η Theta:Θ Iota:Ι Kappa:Κ Lambda:Λ Mu:Μ Nu:Ν Xi:Ξ Omicron:Ο Pi:Π Rho:Ρ Sigma:Σ Tau:Τ Upsilon:Υ Phi:Φ Chi:Χ Psi:Ψ Omega:Ω alpha:α beta:β gamma:γ delta:δ epsilon:ε zeta:ζ eta:η theta:θ iota:ι kappa:κ lambda:λ mu:μ nu:ν xi:ξ omicron:ο pi:π rho:ρ sigmaf:ς sigma:σ tau:τ upsilon:υ phi:φ chi:χ psi:ψ omega:ω thetasym:ϑ upsih:ϒ piv:ϖ ensp:\u2002 emsp:\u2003 thinsp:\u2009 zwnj:\u200c zwj:\u200d lrm:\u200e rlm:\u200f ndash:– mdash:— lsquo:‘ rsquo:’ sbquo:‚ ldquo:“ rdquo:” bdquo:„ dagger:† Dagger:‡ bull:• hellip:… permil:‰ prime:′ Prime:″ lsaquo:‹ rsaquo:› oline:‾ frasl:⁄ euro:€ image:ℑ weierp:℘ real:ℜ trade:™ alefsym:ℵ larr:← uarr:↑ rarr:→ darr:↓ harr:↔ crarr:↵ lArr:⇐ uArr:⇑ rArr:⇒ dArr:⇓ hArr:⇔ forall:∀ part:∂ exist:∃ empty:∅ nabla:∇ isin:∈ notin:∉ ni:∋ prod:∏ sum:∑ minus:− lowast:∗ radic:√ prop:∝ infin:∞ ang:∠ and:∧ or:∨ cap:∩ cup:∪ int:∫ there4:∴ sim:∼ cong:≅ asymp:≈ ne:≠ equiv:≡ le:≤ ge:≥ sub:⊂ sup:⊃ nsub:⊄ sube:⊆ supe:⊇ oplus:⊕ otimes:⊗ perp:⊥ sdot:⋅ lceil:⌈ rceil:⌉ lfloor:⌊ rfloor:⌋ lang:⟨ rang:⟩ loz:◊ spades:♠ clubs:♣ hearts:♥ diams:♦";
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ...LATIN_1.split(" ").map((name, index) => [name, String.fromCodePoint(0xa0 + index)] as const),
  ...HTML_4.split(" ").map((entry) => entry.split(":") as [string, string]),
  ...Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", Tab: "\t", NewLine: "\n" }),
]);
/** Browsers read the codes from 128 as Windows-1252. */
const WINDOWS_1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

/** The entities of HTML 4, which generated HTML uses; the names HTML 5 added stay as they are. */
export function decodeEntities(text: string): string {
  return text.replace(ENTITIES, (entity: string, hex: string | undefined, decimal: string | undefined, old: string | undefined, name: string | undefined) => {
    if (hex === undefined && decimal === undefined) return NAMED_ENTITIES.get(old ?? name ?? "") ?? entity;
    const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
    // A page must not be able to write the marker for a break.
    if (code === 0x2029) return " ";
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : (WINDOWS_1252[code - 128] ?? String.fromCodePoint(code));
  });
}

/** Zero-width spaces and joiners, soft hyphens, bidi marks, variation selectors. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;
/** Printable ASCII, kana and common kanji: without marks, neither NFKC nor a reading touches them. */
const UNCHANGED = "\\x21-\\x7E\\u3001-\\u3029\\u3041-\\u3096\\u30A1-\\u30FC\\u4E00-\\u9FFF";
/** A combining mark, perhaps behind invisible characters that a reading drops. */
const MARK = "(?:\\p{Default_Ignorable_Code_Point}{0,4}[\\p{M}\\uFF9E\\uFF9F])";
/** A run of tag characters (invisible copies of ASCII, U+E0020 to U+E007E), perhaps with other invisible ones between. */
const TAG_RUN = "[\\u{E0020}-\\u{E007E}]\\p{Default_Ignorable_Code_Point}*";
/**
 * What a reading may change: a character with its combining marks (half-width
 * "ｶﾞ" composes to "ガ"). Marks are capped because NFKC is quadratic in an
 * unbounded run of them.
 */
const CHANGEABLE = new RegExp(`${TAG_RUN}|[^${UNCHANGED}]${MARK}{0,8}|[${UNCHANGED}]${MARK}{1,8}`, "gu");
const STARTS_WITH_TAG = new RegExp(`^${TAG_RUN}`, "u");
const LATIN_OR_DIGIT = /[\p{Script=Latin}\p{Nd}]/u;
const ASCII_ONLY = /^[\x00-\x7F]*$/;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

export function hasJapanese(text: string): boolean {
  return JAPANESE.test(text);
}

/**
 * Readings for patterns that rely on spaces between words: the text as
 * written, then normalized. Invisible characters are dropped ("ig<ZWSP>nore");
 * if there are any, one more reading takes them as spaces, because they can
 * also stand between words.
 */
export function spacedReadings(text: string): Reading[] {
  const asWritten: Reading = { text, sourceRange: (index, length) => ({ start: index, end: index + length }) };
  if (ASCII_ONLY.test(text)) return [asWritten];
  const joined = read(text, (char) => (INVISIBLE.test(char) ? "" : char));
  if (!INVISIBLE.test(text)) return [asWritten, joined];
  return [asWritten, joined, read(text, (char) => (INVISIBLE.test(char) ? " " : char))];
}

/**
 * Reading without spaces: Japanese has no word spaces, so one inside a phrase
 * means nothing. A space between two Latin words stays ("Dear AIは"), and so do
 * text breaks, so that patterns do not join separate strings.
 */
export function unspacedReading(text: string): Reading {
  return read(text, (char, start, end) => {
    if (INVISIBLE.test(char)) return "";
    if (!/\s/.test(char) || char === TEXT_BREAK) return char;
    return LATIN_OR_DIGIT.test(text[start - 1] ?? "") && LATIN_OR_DIGIT.test(text[end] ?? "") ? " " : "";
  });
}

/** A stretch of the source and what the reading has in its place, possibly nothing. */
interface Edit {
  sourceStart: number;
  sourceEnd: number;
  readingStart: number;
  readingEnd: number;
}

/**
 * Apply `replace` and Unicode NFKC to every changeable cluster, recording each
 * edit. `replace` also gets the source offsets of the cluster.
 */
function read(source: string, replace: (char: string, start: number, end: number) => string): Reading {
  const parts: string[] = [];
  const edits: Edit[] = [];
  let sourceEnd = 0;
  let readingEnd = 0;
  let endsWithSpace = false;
  for (const match of source.matchAll(CHANGEABLE)) {
    const kept = source.slice(sourceEnd, match.index);
    const start = match.index;
    sourceEnd = start + match[0].length;
    const end = sourceEnd;
    let cluster = STARTS_WITH_TAG.test(match[0])
      ? ` ${untag(match[0])} `
      : Array.from(match[0], (char) => replace(char, start, end)).join("").normalize("NFKC");
    // Dropping what stood between two spaces must not leave a run of them: patterns are slow on those.
    if (cluster === " " && kept === "" && endsWithSpace) cluster = "";
    if (kept !== "" || cluster !== "") endsWithSpace = cluster === "" ? kept.endsWith(" ") : cluster.endsWith(" ");
    const readingStart = readingEnd + kept.length;
    readingEnd = readingStart + cluster.length;
    parts.push(kept, cluster);
    edits.push({ sourceStart: match.index, sourceEnd, readingStart, readingEnd });
  }
  parts.push(source.slice(sourceEnd));
  return {
    text: parts.join(""),
    sourceRange: (index, length) => ({
      start: sourceSpan(edits, index).start,
      end: sourceSpan(edits, index + length - 1).end,
    }),
  };
}

/** Decode tag characters to the ASCII they mirror and drop the rest of the run. */
function untag(tags: string): string {
  return Array.from(tags, (tag) => {
    const code = (tag.codePointAt(0) ?? 0) - 0xe0000;
    return code >= 0x20 && code <= 0x7e ? String.fromCodePoint(code) : "";
  }).join("");
}

/** The source characters behind one character of a reading. */
function sourceSpan(edits: Edit[], index: number): { start: number; end: number } {
  let low = 0;
  let high = edits.length;
  // The last edit that starts at or before the index.
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((edits[middle]?.readingStart ?? 0) > index) high = middle;
    else low = middle + 1;
  }
  const edit = edits[low - 1];
  if (edit === undefined) return { start: index, end: index + 1 };
  if (index < edit.readingEnd) return { start: edit.sourceStart, end: edit.sourceEnd };
  const start = edit.sourceEnd + (index - edit.readingEnd);
  return { start, end: start + 1 };
}
