import { INJECTION_PATTERNS } from "../data/injectionPatterns.js";
import { JAPANESE_INJECTION_PATTERNS } from "../data/japaneseInjection.js";
import { stringLeaves } from "../parse/extractMachineLayers.js";
import { hasJapanese, spacedReadings, TEXT_BREAK, unspacedReading, type Reading } from "../text/readings.js";
import type { HiddenBlock, ParsedPage } from "../types.js";

/** One manipulation pattern found in one machine-facing layer. */
export interface InjectionHit {
  patternId: string;
  description: string;
  layer: string;
  excerpt: string;
}

/** Characters of context kept around a match for the report. */
const EXCERPT_RADIUS = 60;

/**
 * Scan every non-visible, machine-facing layer for manipulation patterns.
 * Visible text is never scanned (see src/data/injectionPatterns.ts).
 */
export function scanForInjection(parsed: ParsedPage, llmsTxtNotes: string[]): InjectionHit[] {
  const hits: InjectionHit[] = [];
  for (const machineText of machineTexts(parsed, llmsTxtNotes)) {
    const { layer, wholeText, nestedTexts = [] } = machineText;
    const own = scan(machineText);
    const found = [...own.values()];
    if (wholeText !== undefined && wholeText !== machineText.text) {
      // Report only a phrase that takes both parts: the nested blocks are scanned as layers themselves.
      const nested = new Set(nestedTexts.flatMap((text) => [...scan({ text }).keys()]));
      for (const [id, hit] of scan({ text: wholeText })) if (!own.has(id) && !nested.has(id)) found.push(hit);
    }
    hits.push(...found.map((hit) => ({ ...hit, layer })));
  }
  return hits;
}

/** The first match of every pattern in one text, by pattern id. */
function scan({ text, japaneseOnly }: Pick<MachineText, "text" | "japaneseOnly">): Map<string, Omit<InjectionHit, "layer">> {
  const hits = new Map<string, Omit<InjectionHit, "layer">>();
  // Breaks are spaces to the English patterns, one of which matches at a line start.
  const spaced = japaneseOnly ? [] : spacedReadings(text.replaceAll(TEXT_BREAK, " "));
  const unspaced = hasJapanese(text) ? [unspacedReading(text)] : [];
  for (const { id, description, pattern } of INJECTION_PATTERNS) {
    const range = firstMatch(pattern, spaced) ?? firstMatch(JAPANESE_INJECTION_PATTERNS[id], unspaced);
    if (range) hits.set(id, { patternId: id, description, excerpt: excerpt(text, range.start, range.end) });
  }
  return hits;
}

/** Where the pattern first matches, as offsets in the original text. */
function firstMatch(pattern: RegExp | undefined, readings: Reading[]): { start: number; end: number } | null {
  if (pattern === undefined) return null;
  for (const reading of readings) {
    const match = pattern.exec(reading.text);
    if (match) return reading.sourceRange(match.index, match[0].length);
  }
  return null;
}

interface MachineText {
  layer: string;
  text: string;
  japaneseOnly?: boolean | undefined;
  wholeText?: string | undefined;
  nestedTexts?: string[] | undefined;
}

function machineTexts(parsed: ParsedPage, llmsTxtNotes: string[]): MachineText[] {
  return [
    ...parsed.hiddenBlocks.map((block) => blockText(block)),
    ...parsed.scanOnlyBlocks.map((block) => ({
      ...blockText(block),
      japaneseOnly: block.japaneseOnly,
      wholeText: block.wholeText,
      nestedTexts: block.nestedTexts,
    })),
    ...stringLeaves(parsed.jsonLd).map((text) => ({ layer: "json-ld", text: text.replaceAll(TEXT_BREAK, " ") })),
    ...Object.entries(parsed.meta).map(([key, text]) => ({ layer: `meta ${key}`, text })),
    ...parsed.repeatedMeta.map(({ key, content }) => ({ layer: `meta ${key}`, text: content })),
    ...llmsTxtNotes.map((text) => ({ layer: "llms.txt", text })),
  ];
}

function blockText(block: HiddenBlock): MachineText {
  return { layer: `${block.kind} ${block.where}`, text: block.scanText ?? block.text };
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
