import { INJECTION_PATTERNS } from "../data/injectionPatterns.js";
import { JAPANESE_INJECTION_PATTERNS } from "../data/japaneseInjection.js";
import { hasJapanese, spacedReadings, TEXT_BREAK, unspacedReading, type Reading } from "../text/readings.js";
import type { ParsedPage, UnseenText } from "../types.js";

/** One manipulation pattern found in one place that people do not see. */
export interface InjectionHit {
  patternId: string;
  description: string;
  layer: string;
  excerpt: string;
}

/** Characters of context kept around a match for the report. */
const EXCERPT_RADIUS = 60;
/** Characters read to look passages up in the shown text. Past it, a passage counts as not shown. */
const LOOKUP_BUDGET = 100_000_000;

/**
 * Scan every text that people are not shown for manipulation patterns
 * (ADR-0007). Shown text is never scanned (see src/data/injectionPatterns.ts).
 *
 * A match is judged by its passage: the paragraph, attribute value or JSON
 * string around it. It is dropped when people are shown the same passage in
 * full (exception 4), and reported once however often the page repeats it.
 */
export function scanForInjection(parsed: ParsedPage, llmsTxtNotes: string[]): InjectionHit[] {
  const hits: InjectionHit[] = [];
  const isShown = shownLookup(parsed.shownText);
  const reported = new Set<string>();
  const texts: UnseenText[] = [...parsed.unseenTexts, ...llmsTxtNotes.map((text) => ({ where: "llms.txt", text }))];
  for (const { where, text, seams } of texts) {
    // Breaks are spaces to the English patterns, one of which matches at a line start.
    const spaced = spacedReadings(text.replaceAll(TEXT_BREAK, " "));
    const unspaced = hasJapanese(text) ? [unspacedReading(text)] : [];
    for (const { id, description, pattern } of INJECTION_PATTERNS) {
      const isNew = (passage: string) => !reported.has(`${id} ${passage}`) && !isShown(passage);
      const match = firstMatch(pattern, spaced, { text, seams }, isNew) ?? firstMatch(JAPANESE_INJECTION_PATTERNS[id], unspaced, { text, seams }, isNew);
      if (match === null) continue;
      reported.add(`${id} ${match.passage}`);
      hits.push({ patternId: id, description, layer: where, excerpt: excerpt(text, match.start, match.end) });
    }
  }
  return hits;
}

interface Match {
  /** Offsets in the original text. */
  start: number;
  end: number;
  passage: string;
}

/** The first match in a passage that `accepts` takes. */
function firstMatch(pattern: RegExp | undefined, readings: Reading[], source: Pick<UnseenText, "text" | "seams">, accepts: (passage: string) => boolean): Match | null {
  const { text, seams } = source;
  if (pattern === undefined) return null;
  const next = searchable(pattern);
  for (const reading of readings) {
    let judgedUpTo = 0;
    next.lastIndex = 0;
    for (let match = next.exec(reading.text); match !== null; match = next.exec(reading.text)) {
      const { start, end } = reading.sourceRange(match.index, match[0].length);
      // The next match may begin inside this one.
      next.lastIndex = match.index + 1;
      if (end <= judgedUpTo || (seams !== undefined && !crossesSeam(seams, start, end))) continue;
      const around = passageAround(text, start, end);
      const passage = squash(text.slice(around.start, around.end));
      if (accepts(passage)) return { start, end, passage };
      judgedUpTo = around.end;
    }
  }
  return null;
}

/** `seams` are in ascending order. */
function crossesSeam(seams: number[], start: number, end: number): boolean {
  let [low, high] = [0, seams.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((seams[middle] ?? 0) <= start) low = middle + 1;
    else high = middle;
  }
  return (seams[low] ?? Number.POSITIVE_INFINITY) < end;
}

/** Copies of the patterns that can search on from a position. Compiling one per text would dominate the scan. */
const searchablePatterns = new WeakMap<RegExp, RegExp>();

function searchable(pattern: RegExp): RegExp {
  const known = searchablePatterns.get(pattern) ?? new RegExp(pattern.source, `${pattern.flags}g`);
  searchablePatterns.set(pattern, known);
  return known;
}

/** From the text break before the match to the one after it. */
function passageAround(text: string, start: number, end: number): { start: number; end: number } {
  const next = text.indexOf(TEXT_BREAK, end);
  return { start: start === 0 ? 0 : text.lastIndexOf(TEXT_BREAK, start - 1) + 1, end: next === -1 ? text.length : next };
}

function shownLookup(shownText: string): (passage: string) => boolean {
  const known = new Map<string, boolean>();
  let shown: string | undefined;
  let budget = LOOKUP_BUDGET;
  return (passage) => {
    const answer = known.get(passage);
    if (answer !== undefined) return answer;
    if (budget <= 0) return false;
    shown ??= squash(shownText);
    budget -= shown.length + passage.length;
    const isShown = contains(shown, passage);
    known.set(passage, isShown);
    return isShown;
  };
}

/** Knuth–Morris–Pratt: includes() takes quadratic time where both texts repeat themselves. */
function contains(text: string, part: string): boolean {
  if (part.length > text.length) return false;
  /** For each length of a partial match, the longest shorter one that ends at the same place. */
  const shorter = new Uint32Array(part.length + 1);
  const extend = (matched: number, code: number) => {
    let length = matched;
    while (length > 0 && part.charCodeAt(length) !== code) length = shorter[length] ?? 0;
    return part.charCodeAt(length) === code ? length + 1 : 0;
  };
  for (let index = 1; index < part.length; index += 1) shorter[index + 1] = extend(shorter[index] ?? 0, part.charCodeAt(index));
  let matched = 0;
  for (let index = 0; index < text.length && matched < part.length; index += 1) matched = extend(matched, text.charCodeAt(index));
  return matched === part.length;
}

/**
 * Text without whitespace, which depends on the markup, and without invisible
 * characters. Tag characters stay: they are a hidden copy of ASCII text.
 */
function squash(text: string): string {
  return text.replace(/(?:\s|(?![\u{E0000}-\u{E007F}])\p{Default_Ignorable_Code_Point})+/gu, "");
}

/** The match with some context, quoted from the original text without splitting a surrogate pair. */
function excerpt(text: string, matchStart: number, matchEnd: number): string {
  let start = Math.max(0, matchStart - EXCERPT_RADIUS);
  let end = Math.min(text.length, matchEnd + EXCERPT_RADIUS);
  if (splitsSurrogatePair(text, start)) start -= 1;
  if (splitsSurrogatePair(text, end)) end += 1;
  const quote = text.slice(start, end).replaceAll(TEXT_BREAK, " ");
  return `${start > 0 ? "…" : ""}${quote}${end < text.length ? "…" : ""}`;
}

function splitsSurrogatePair(text: string, index: number): boolean {
  return index > 0 && index < text.length && (text.codePointAt(index - 1) ?? 0) > 0xffff;
}
