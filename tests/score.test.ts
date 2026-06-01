import { describe, expect, it } from "vitest";
import { computeScore } from "../src/score/score.js";
import { auditSnapshot } from "../src/index.js";
import { snapshotFrom } from "./helpers.js";

describe("computeScore", () => {
  it("sums earned points and rescales to 0..100", () => {
    const score = computeScore([
      { category: "metadata", findings: [], earned: 20, possible: 25 },
      { category: "structured-data", findings: [], earned: 30, possible: 30 },
      { category: "content", findings: [], earned: 20, possible: 25 },
      { category: "integrity", findings: [], earned: 20, possible: 20 },
    ]);
    expect(score.total).toBe(90); // 90/100
    expect(score.byCategory).toHaveLength(4);
  });

  it("returns 0 when there is nothing to score", () => {
    expect(computeScore([]).total).toBe(0);
  });
});

describe("auditSnapshot (end to end, no network)", () => {
  it("scores a good page high", () => {
    const result = auditSnapshot(snapshotFrom("good-page.html"));
    expect(result.score.total).toBeGreaterThanOrEqual(85);
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it("scores a bad page low", () => {
    const result = auditSnapshot(snapshotFrom("bad-page.html"));
    expect(result.score.total).toBeLessThan(20);
  });
});
