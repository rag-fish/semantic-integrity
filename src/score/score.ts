import type { AnalyzerReport, CategoryScore, Finding, LLMReadinessScore, ScoreGate, Verdict } from "../types.js";

/** Highest total a page can score once any manipulation pattern is found (ADR-0004 addendum). */
export const INJECTION_SCORE_CAP = 20;

const INJECTION_PREFIX = "parity.injection.";

/**
 * Aggregate analyzer reports into a single LLM Readiness Score.
 * Each analyzer owns a fixed point budget; the total is their sum, rescaled
 * to 0..100 (ADR-0003). A post-summation integrity gate then caps the total
 * when an analyzer reported manipulation, whatever the other analyzers earned.
 */
export function computeScore(reports: AnalyzerReport[]): LLMReadinessScore {
  const byCategory: CategoryScore[] = reports.map((r) => ({
    category: r.category,
    earned: r.earned,
    possible: r.possible,
  }));

  const earned = reports.reduce((sum, r) => sum + r.earned, 0);
  const possible = reports.reduce((sum, r) => sum + r.possible, 0);
  const uncappedTotal = possible === 0 ? 0 : Math.round((earned / possible) * 100);

  const gate = integrityGate(reports.flatMap((r) => r.findings));
  const total = gate === null ? uncappedTotal : Math.min(uncappedTotal, gate.cap);

  return { total, uncappedTotal, gate, byCategory };
}

/** "FAIL" when the integrity gate fired; it says nothing else about quality. */
export function verdictOf(score: LLMReadinessScore): Verdict {
  return score.gate === null ? "PASS" : "FAIL";
}

function integrityGate(findings: Finding[]): ScoreGate | null {
  const injections = findings.filter((f) => f.id.startsWith(INJECTION_PREFIX));
  if (injections.length === 0) return null;
  return {
    reason: "injection",
    cap: INJECTION_SCORE_CAP,
    findingIds: [...new Set(injections.map((f) => f.id))],
  };
}
