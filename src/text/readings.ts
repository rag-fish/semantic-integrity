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

/** Zero-width spaces and joiners, soft hyphens, bidi marks, variation selectors. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;
/**
 * A character with its combining marks (half-width "ｶﾞ" composes to "ガ") that
 * a reading may change. Printable ASCII, kana and common kanji without marks
 * are skipped: neither NFKC nor a reading touches them.
 */
const CHANGEABLE =
  /[^\x21-\x7E\u3001-\u3029\u3041-\u3096\u30A1-\u30FC\u4E00-\u9FFF][\p{M}\uFF9E\uFF9F]*|[\s\S][\p{M}\uFF9E\uFF9F]+/gu;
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
  const joined = read(text, (char) => reveal(char, ""));
  if (!INVISIBLE.test(text)) return [asWritten, joined];
  return [asWritten, joined, read(text, (char) => reveal(char, " "))];
}

/**
 * Reading without spaces: Japanese has no word spaces, so one inside a phrase
 * means nothing. Text breaks stay, so patterns do not join separate strings.
 */
export function unspacedReading(text: string): Reading {
  return read(text, (char) => (/\s/.test(char) && char !== TEXT_BREAK ? "" : reveal(char, "")));
}

/** Tag characters (U+E0020 to U+E007E) are invisible copies of ASCII; other invisible characters carry no text. */
function reveal(char: string, invisibleAs: string): string {
  if (!INVISIBLE.test(char)) return char;
  const code = char.codePointAt(0) ?? 0;
  return code >= 0xe0020 && code <= 0xe007e ? String.fromCodePoint(code - 0xe0000) : invisibleAs;
}

/** A stretch of the source and what the reading has in its place, possibly nothing. */
interface Edit {
  sourceStart: number;
  sourceEnd: number;
  readingStart: number;
  readingEnd: number;
}

/** Apply `replace` and Unicode NFKC to every changeable cluster, recording each edit. */
function read(source: string, replace: (char: string) => string): Reading {
  const parts: string[] = [];
  const edits: Edit[] = [];
  let sourceEnd = 0;
  let readingEnd = 0;
  for (const match of source.matchAll(CHANGEABLE)) {
    const kept = source.slice(sourceEnd, match.index);
    const cluster = Array.from(match[0], replace).join("").normalize("NFKC");
    const readingStart = readingEnd + kept.length;
    sourceEnd = match.index + match[0].length;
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

/** The source characters behind one character of a reading. */
function sourceSpan(edits: Edit[], index: number): { start: number; end: number } {
  let last = edits.length - 1;
  while (last >= 0 && (edits[last]?.readingStart ?? 0) > index) last -= 1;
  const edit = edits[last];
  if (edit === undefined) return { start: index, end: index + 1 };
  if (index < edit.readingEnd) return { start: edit.sourceStart, end: edit.sourceEnd };
  const start = edit.sourceEnd + (index - edit.readingEnd);
  return { start, end: start + 1 };
}
