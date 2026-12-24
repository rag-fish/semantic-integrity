import { INJECTION_PATTERNS } from "../data/injectionPatterns.js";
import { JAPANESE_INJECTION_PATTERNS } from "../data/japaneseInjection.js";
import { decodeEntities, hasJapanese, spacedReadings, TAG, TEXT_BREAK, unspacedReading, type Reading } from "../text/readings.js";
import { collapse, GAP } from "../parse/scanText.js";
import type { HiddenBlockKind, Markup, ParsedPage, UnseenText } from "../types.js";

/** One manipulation pattern found in one place that people do not see. */
export interface InjectionHit {
  patternId: string;
  description: string;
  layer: string;
  excerpt: string;
}

/** Characters of context kept around a match for the report. */
const EXCERPT_RADIUS = 60;
/** Characters read to look passages up in the shown text, as written and without Markdown marks each. Past it, a passage counts as not shown. */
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
  const reportedAt = new Set<string>();
  const texts: UnseenText[] = [...parsed.unseenTexts, ...llmsTxtNotes.map((text) => ({ where: "llms.txt", text }))];
  for (const { where, text, seams, markup, source, isPart = false } of texts) {
    // Breaks are spaces to the English patterns, one of which matches at a line start.
    const spaced = spacedReadings(text.replaceAll(TEXT_BREAK, " "));
    const unspaced = hasJapanese(text) ? [unspacedReading(text)] : [];
    for (const { id, description, pattern, patternInStrings } of INJECTION_PATTERNS) {
      if (isPart && reportedAt.has(`${id} ${where}`)) continue;
      const isNew = (passage: Passage) => !reported.has(`${id} ${passage.squashed}`) && !isShown(passage, source, patternInStrings !== undefined);
      const match = firstMatch(source === undefined ? pattern : (patternInStrings ?? pattern), spaced, { text, seams, markup }, isNew) ?? firstMatch(JAPANESE_INJECTION_PATTERNS[id], unspaced, { text, seams, markup }, isNew);
      if (match === null) continue;
      reportedAt.add(`${id} ${where}`);
      reported.add(`${id} ${match.passage.squashed}`);
      hits.push({ patternId: id, description, layer: where, excerpt: excerpt(text, match.start, match.end) });
    }
  }
  hits.push(...scanSources(parsed, new Set(hits.map(({ patternId }) => patternId))));
  return hits;
}

/** Characters beside a cut in which a match is not judged. */
const CUT_CONTEXT = 200;
/** Layers made of elements. The strings in the others are all in `unseenTexts`. */
const ELEMENT_LAYERS: ReadonlySet<HiddenBlockKind> = new Set(["hidden", "offscreen", "css-hidden", "sr-only", "aria-hidden", "noscript", "template", "custom-tag"]);

/**
 * Each unseen element with everything in it, for the patterns not found yet: a
 * model that reads the source also finds a phrase that runs into a <noscript>
 * or a data script, which `unseenTexts` lists apart. Such a phrase has no
 * passage, so it is dropped when people are shown its own words.
 */
function scanSources(parsed: ParsedPage, reported: Set<string>): InjectionHit[] {
  const isShown = lookupIn(() => squash(parsed.shownText));
  const hits: InjectionHit[] = [];
  const sources = [
    ...parsed.hiddenBlocks.filter(({ kind }) => ELEMENT_LAYERS.has(kind)).map(({ kind, where, text, scanText = text, scanCut }) => ({ layer: `${kind} ${where}`, text: scanText, cut: scanCut })),
    ...parsed.unseenSources.map(({ where, text }) => ({ layer: where, text, cut: undefined })),
  ];
  // A text that was read as a whole before has nothing new.
  const seen = new Set(parsed.unseenTexts.filter(({ seams, source }) => seams === undefined && source === undefined).map(({ text }) => text));
  for (const { layer, text, cut } of sources.flatMap(readings)) {
    if (seen.has(text)) continue;
    seen.add(text);
    // What rules a match out may be left out there. The text around has both.
    const isAtCut = ({ start, end }: Range) => cut !== undefined && end > cut - CUT_CONTEXT && start < cut + GAP.length + CUT_CONTEXT;
    const spaced = spacedReadings(text.replaceAll(TEXT_BREAK, " "));
    const unspaced = hasJapanese(text) ? [unspacedReading(text)] : [];
    const isNew = ({ start, end }: Range) => !isAtCut({ start, end }) && !isShown(squash(text.slice(start, end))) && !isShown(squash(withoutTags(withoutComments(text.slice(start, end)))));
    for (const { id, description, pattern } of INJECTION_PATTERNS) {
      if (reported.has(id)) continue;
      const range = matches(pattern, spaced).find(isNew) ?? matches(JAPANESE_INJECTION_PATTERNS[id], unspaced).find(isNew);
      if (range === undefined) continue;
      reported.add(id);
      hits.push({ patternId: id, description, layer, excerpt: excerpt(text, range.start, range.end) });
    }
  }
  return hits;
}

interface Source {
  layer: string;
  text: string;
  /** See HiddenBlock.scanCut. */
  cut: number | undefined;
}

/** As written, and with a space for each tag and comment; what comments say is read a third time, because their marks can be text. */
function readings({ layer, text, cut }: Source): Source[] {
  const changes = [(part: string) => part, (part: string) => withoutTags(withoutComments(part)), ...(text.includes("<!--") ? [(part: string) => withoutTags(part.replace(/<!--|-->/g, " "))] : [])];
  return changes.map((change) => {
    if (cut === undefined) return { layer, text: change(text), cut };
    const start = change(text.slice(0, cut));
    return { layer, text: `${start}${GAP}${change(text.slice(cut + GAP.length))}`, cut: start.length };
  });
}

/** Raw markup is one string to the parser, with its tags. Each is a space here, or a longer run of them would be slow to match. */
function withoutTags(text: string): string {
  return /[<&]/.test(text) ? collapse(decodeEntities(text.replace(TAG, " ")), true) : text;
}

function withoutComments(text: string): string {
  // Up to the last end of one, every comment has an end, so the search is not repeated.
  const end = text.lastIndexOf("-->") + 3;
  return text.slice(0, end).replace(/<!--(?:-?>|[^]*?-->)/g, " ") + text.slice(end);
}

/** Every match of a pattern that does not begin inside another, as offsets in the original text. */
function matches(pattern: RegExp | undefined, readings: Reading[]): Range[] {
  if (pattern === undefined) return [];
  const next = searchable(pattern);
  next.lastIndex = 0;
  return readings.flatMap((reading) => [...reading.text.matchAll(next)].map((match) => reading.sourceRange(match.index, match[0].length)));
}

type Range = Pick<Match, "start" | "end">;

interface Match {
  /** Offsets in the original text. */
  start: number;
  end: number;
  passage: Passage;
}

/** The text around a match, without tags, and the same without spaces and invisible characters. */
interface Passage {
  written: string;
  squashed: string;
}

/** The first match in a passage that `accepts` takes. */
function firstMatch(pattern: RegExp | undefined, readings: Reading[], source: Pick<UnseenText, "text"> & { seams: number[] | undefined; markup: Markup | undefined }, accepts: (passage: Passage) => boolean): Match | null {
  const { text, seams, markup } = source;
  if (pattern === undefined) return null;
  const next = searchable(pattern);
  for (const reading of readings) {
    // In a string with tags, what a tag says is judged apart from the text, which people may be shown without it.
    const judgedUpTo = { text: 0, tags: 0 };
    next.lastIndex = 0;
    for (let match = next.exec(reading.text); match !== null; match = next.exec(reading.text)) {
      const { start, end } = reading.sourceRange(match.index, match[0].length);
      // The next match may begin inside this one.
      next.lastIndex = match.index + 1;
      const isText = markup === undefined || !touchesTag(markup.tags, start, end) || (!touchesTag(markup.tags, start, start + 1) && !touchesTag(markup.tags, end - 1, end) && ["", " "].some((space) => pattern.test(text.slice(start, end).replace(TAG, space))));
      const kind = isText ? "text" : "tags";
      if (end <= judgedUpTo[kind] || (seams !== undefined && !crossesSeam(seams, start, end))) continue;
      const around = passageAround(text, start, end, markup?.breaks ?? []);
      if (seams !== undefined) {
        around.start = Math.max(around.start, seams[firstWhere(seams, (seam) => seam > start) - 1] ?? 0);
        around.end = Math.min(around.end, seams[firstWhere(seams, (seam) => seam >= end)] ?? text.length);
      }
      const raw = text.slice(around.start, around.end);
      const written = markup?.isHtml === true && kind === "text" ? decodeEntities(raw.replace(TAG, "")) : raw;
      const passage = { written, squashed: squash(written) };
      if (accepts(passage)) return { start, end, passage };
      judgedUpTo[kind] = around.end;
    }
  }
  return null;
}

/** `seams` are in ascending order. */
function crossesSeam(seams: number[], start: number, end: number): boolean {
  return (seams[firstWhere(seams, (seam) => seam > start)] ?? Number.POSITIVE_INFINITY) < end;
}

function touchesTag(tags: Markup["tags"], start: number, end: number): boolean {
  return (tags[firstWhere(tags, (tag) => tag.end > start)]?.start ?? Number.POSITIVE_INFINITY) < end;
}

/** Index of the first item that `holds` for, which then holds for all after it; the length if there is none. */
function firstWhere<T>(items: readonly T[], holds: (item: T) => boolean): number {
  let [low, high] = [0, items.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds(items[middle] as T)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Copies of the patterns that can search on from a position. Compiling one per text would dominate the scan. */
const searchablePatterns = new WeakMap<RegExp, RegExp>();

function searchable(pattern: RegExp): RegExp {
  const known = searchablePatterns.get(pattern) ?? new RegExp(pattern.source, `${pattern.flags}g`);
  searchablePatterns.set(pattern, known);
  return known;
}

/** From the text break before the match to the one after it; `breaks` are others, in ascending order. */
function passageAround(text: string, start: number, end: number, breaks: readonly number[]): { start: number; end: number } {
  if (breaks.length > 0) return { start: breaks[firstWhere(breaks, (at) => at > start) - 1] ?? 0, end: breaks[firstWhere(breaks, (at) => at >= end)] ?? text.length };
  const next = text.indexOf(TEXT_BREAK, end);
  return { start: start === 0 ? 0 : text.lastIndexOf(TEXT_BREAK, start - 1) + 1, end: next === -1 ? text.length : next };
}

/** Marks of quotes, headings, lists, emphasis, tables and code in Markdown. */
const MARKDOWN_MARKS = /(?<!\S)(?:\d{1,9}[.)]|\[[ x]\])(?!\S)|[>#*_`~+|\u2013\u2014-]/gi;

function unmarked(text: string): string {
  return squash(text.replace(MARKDOWN_MARKS, ""));
}

/**
 * Whether people are shown a passage: as written, or for a string in JSON
 * without its Markdown marks. "### System:" is not the "System:" of a sentence,
 * so where the marks are what matched, only a block of its own will do.
 */
function shownLookup(shownText: string): (passage: Passage, source: UnseenText["source"], matchesMarks: boolean) => boolean {
  const isShown = lookupIn(() => squash(shownText));
  const isShownUnmarked = lookupIn(() => unmarked(shownText));
  let blocks: Set<string> | undefined;
  return ({ squashed, written }, source, matchesMarks) => {
    if (isShown(squashed)) return true;
    if (source !== "json") return false;
    if (!matchesMarks) return isShownUnmarked(unmarked(written));
    blocks ??= new Set(shownText.split(TEXT_BREAK).map(unmarked));
    const block = unmarked(written);
    return block !== "" && blocks.has(block);
  };
}

function lookupIn(textToSearch: () => string): (passage: string) => boolean {
  const known = new Map<string, boolean>();
  let shown: string | undefined;
  let budget = LOOKUP_BUDGET;
  return (passage) => {
    // Nothing but tags and invisible characters.
    if (passage === "") return false;
    const answer = known.get(passage);
    if (answer !== undefined) return answer;
    if (budget <= 0) return false;
    shown ??= textToSearch();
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
 * characters or symbols, which are icons that the shown text can leave out. Quotation marks are straight: many sites curl them only in the text. Tag characters stay: they are a hidden copy of ASCII text.
 * So do symbols that a pattern reads as letters, such as circled ones.
 * Longer runs in one match would overflow the stack.
 */
function squash(text: string): string {
  return text
    .replace(/(?:\s|(?![\u2100-\u214f\u2460-\u24ff\u3200-\u33ff\u{1f100}-\u{1f2ff}])\p{So}|[\p{Co}\u2190-\u21ff\u25a0-\u25ff\u27f0-\u27ff\u{1f3fb}-\u{1f3ff}]|(?![\u{E0000}-\u{E007F}])\p{Default_Ignorable_Code_Point}){1,1000}/gu, "")
    .replace(/[\u201c-\u201f]/g, '"')
    .replace(/[\u2018-\u201b]/g, "'")
    .replaceAll("\u2026", "...");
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
