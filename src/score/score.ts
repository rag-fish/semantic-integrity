import type { AnalyzerReport, CategoryScore, LLMReadinessScore } from "../types.js";

/**
 * Aggregate analyzer reports into a single LLM Readiness Score.
 * Each analyzer owns a fixed point budget; the total is their sum (max 100).
 * Weights live in the analyzers themselves, keeping this function trivial.
 */
export function computeScore(reports: AnalyzerReport[]): LLMReadinessScore {
  const byCategory: CategoryScore[] = reports.map((r) => ({
    category: r.category,
    earned: r.earned,
    possible: r.possible,
  }));

  const earned = reports.reduce((sum, r) => sum + r.earned, 0);
  const possible = reports.reduce((sum, r) => sum + r.possible, 0);
  const total = possible === 0 ? 0 : Math.round((earned / possible) * 100);

  return { total, byCategory };
}
