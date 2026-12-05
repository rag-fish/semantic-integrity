import type { AnalyzerReport, Finding, ParsedPage } from "../types.js";

const CATEGORY = "content" as const;
const POSSIBLE = 25;

/**
 * Marketing/fluff lexicon used by the factual-density heuristic.
 * This is intentionally small and transparent. It is a heuristic signal, not a
 * judgment of truth: it flags copy that is adjective-heavy and fact-light.
 */
const FLUFF_WORDS = [
  "amazing", "premium", "luxurious", "exclusive", "stunning", "incredible",
  "world-class", "revolutionary", "best", "finest", "ultimate", "unparalleled",
  "must-have", "perfect", "gorgeous", "iconic", "unbeatable", "magical",
];

/** Concrete-fact signals: digits and common units/currency/percent symbols. */
const FACT_PATTERN = /\d|%|€|\$|¥|£|\b(cm|mm|kg|g|ml|l|oz|inch|in|ft)\b/gi;

/**
 * Content analyzer (25 pts).
 * Headings (10), visible FAQ (5), and factual density (10).
 */
export function analyzeContent(parsed: ParsedPage): AnalyzerReport {
  const findings: Finding[] = [];
  let earned = 0;

  const h1Count = parsed.headings.filter((h) => h.level === 1).length;
  if (h1Count >= 1) {
    earned += 5;
    findings.push(pass("content.h1", "Primary heading (h1) present"));
  } else {
    findings.push(warn("content.h1", "No h1 heading"));
  }

  const sectionCount = parsed.headings.filter((h) => h.level >= 2).length;
  if (sectionCount >= 2) {
    earned += 5;
    findings.push(pass("content.sections", `Sectioned content (${sectionCount} subheadings)`));
  } else {
    findings.push(warn("content.sections", "Few or no section headings"));
  }

  if (parsed.faqVisible) {
    earned += 5;
    findings.push(pass("content.faq", "Visible FAQ structure detected"));
  } else {
    findings.push(warn("content.faq", "No visible FAQ structure"));
  }

  const density = scoreFactualDensity(parsed.visibleText);
  earned += density.points;
  findings.push({
    id: "content.factual-density",
    category: CATEGORY,
    severity: density.points >= 7 ? "pass" : density.points >= 4 ? "warn" : "fail",
    message: `Factual density (heuristic): ${density.points}/10`,
    detail: `facts=${density.factCount}, fluff=${density.fluffCount}, words=${density.wordCount}`,
    heuristic: true,
  });

  return { category: CATEGORY, findings, earned, possible: POSSIBLE };
}

interface DensityResult {
  points: number;
  factCount: number;
  fluffCount: number;
  wordCount: number;
}

/**
 * Heuristic only. Starts at full marks and deducts for absence of concrete
 * facts and for marketing-heavy copy. Short pages cannot earn full marks
 * because there is too little signal to assess.
 */
function scoreFactualDensity(text: string): DensityResult {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const fluffCount = words.filter((w) => FLUFF_WORDS.includes(w.replace(/[.,!?;:]/g, ""))).length;
  const factCount = (text.match(FACT_PATTERN) ?? []).length;

  if (wordCount < 30) {
    return { points: 2, factCount, fluffCount, wordCount };
  }

  let points = 10;
  if (factCount === 0) points -= 5;
  const fluffRatio = fluffCount / wordCount;
  if (fluffRatio > 0.02) points -= 3;
  if (fluffCount >= 5 && factCount === 0) points -= 2;

  return { points: clamp(points, 0, 10), factCount, fluffCount, wordCount };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function pass(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "pass", message, detail };
}
function warn(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "warn", message, detail };
}
