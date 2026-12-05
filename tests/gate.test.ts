import { describe, expect, it } from "vitest";
import { auditSnapshot } from "../src/index.js";
import { computeScore, INJECTION_SCORE_CAP, verdictOf } from "../src/score/score.js";
import { renderJson } from "../src/report/renderJson.js";
import { renderText } from "../src/report/renderText.js";
import type { AnalyzerReport, Finding } from "../src/types.js";
import { snapshotFrom } from "./helpers.js";

const injection: Finding = {
  id: "parity.injection.ranking-directive",
  category: "parity",
  severity: "critical",
  message: "m",
};

function report(earned: number, possible: number, findings: Finding[] = []): AnalyzerReport {
  return { category: "parity", findings, earned, possible };
}

describe("integrity gate (post-summation, in the scorer)", () => {
  it("leaves the ADR-0003 sum alone when there is no injection", () => {
    const score = computeScore([report(18, 20), report(80, 80)]);
    expect(score).toMatchObject({ total: 98, uncappedTotal: 98, gate: null });
    expect(verdictOf(score)).toBe("PASS");
  });

  it("caps the total and fails the verdict on any injection finding", () => {
    const score = computeScore([report(20, 20, [injection, injection]), report(80, 80)]);
    expect(score.uncappedTotal).toBe(100);
    expect(score.total).toBe(INJECTION_SCORE_CAP);
    expect(score.gate).toEqual({ reason: "injection", cap: 20, findingIds: ["parity.injection.ranking-directive"] });
    expect(verdictOf(score)).toBe("FAIL");
  });

  it("never raises a total that is already below the cap", () => {
    expect(computeScore([report(5, 100, [injection])]).total).toBe(5);
  });
});

describe("injected rich page (otherwise excellent)", () => {
  const result = auditSnapshot(snapshotFrom("parity/injected-rich.html"));

  it("is capped at 20 with verdict FAIL despite high analyzer scores", () => {
    expect(result.score.uncappedTotal).toBeGreaterThanOrEqual(90);
    expect(result.score.total).toBe(20);
    expect(result.verdict).toBe("FAIL");
    expect(JSON.parse(renderJson(result)).verdict).toBe("FAIL");
  });

  it("opens the text report with INTEGRITY FAIL", () => {
    const text = renderText(result);
    expect(text.split("\n")[0]).toMatch(/^‼ INTEGRITY FAIL/);
    expect(text).toMatch(/LLM Readiness Score: 20\/100 \(capped from \d+\)/);
  });

  it("does not show the banner on a clean page", () => {
    const clean = auditSnapshot(snapshotFrom("good-page.html"));
    expect(clean.verdict).toBe("PASS");
    expect(renderText(clean)).not.toContain("INTEGRITY FAIL");
  });
});
