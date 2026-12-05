import { INJECTION_PATTERNS } from "../data/injectionPatterns.js";
import { stringLeaves } from "../parse/extractMachineLayers.js";
import type { ParsedPage } from "../types.js";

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
  for (const { layer, text } of machineTexts(parsed, llmsTxtNotes)) {
    for (const { id, description, pattern } of INJECTION_PATTERNS) {
      const match = pattern.exec(text);
      if (match) hits.push({ patternId: id, description, layer, excerpt: excerpt(text, match.index, match[0].length) });
    }
  }
  return hits;
}

function machineTexts(parsed: ParsedPage, llmsTxtNotes: string[]): { layer: string; text: string }[] {
  return [
    ...parsed.hiddenBlocks.map((block) => ({ layer: `${block.kind} ${block.where}`, text: block.text })),
    ...stringLeaves(parsed.jsonLd).map((text) => ({ layer: "json-ld", text })),
    ...Object.entries(parsed.meta).map(([key, text]) => ({ layer: `meta ${key}`, text })),
    ...llmsTxtNotes.map((text) => ({ layer: "llms.txt", text })),
  ];
}

function excerpt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - EXCERPT_RADIUS);
  const end = Math.min(text.length, index + length + EXCERPT_RADIUS);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
