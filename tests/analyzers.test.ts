import { describe, expect, it } from "vitest";
import { parsePage } from "../src/parse/parsePage.js";
import { analyzeMetadata } from "../src/analyze/analyzeMetadata.js";
import { analyzeStructuredData } from "../src/analyze/analyzeStructuredData.js";
import { analyzeContent } from "../src/analyze/analyzeContent.js";
import { analyzeIntegrity } from "../src/analyze/analyzeIntegrity.js";
import { loadFixture, snapshotFrom } from "./helpers.js";

const good = () => parsePage(loadFixture("good-page.html"));
const bad = () => parsePage(loadFixture("bad-page.html"));

describe("analyzeMetadata", () => {
  it("rewards a complete, indexable page", () => {
    const report = analyzeMetadata(good(), snapshotFrom("good-page.html"));
    expect(report.earned).toBe(20); // title+desc+canonical+indexable, no llms.txt
  });

  it("gives full marks when llms.txt is present", () => {
    const snap = snapshotFrom("good-page.html", {
      llmsTxt: { present: true, url: "https://example.com/llms.txt", statusCode: 200 },
    });
    expect(analyzeMetadata(good(), snap).earned).toBe(22);
  });

  it("penalizes noindex and missing metadata", () => {
    const report = analyzeMetadata(bad(), snapshotFrom("bad-page.html"));
    expect(report.earned).toBe(5); // title only
    expect(report.findings.some((f) => f.id === "metadata.robots" && f.severity === "fail")).toBe(true);
  });
});

describe("analyzeStructuredData", () => {
  it("rewards JSON-LD, Product, and rich entities", () => {
    expect(analyzeStructuredData(good(), "product").earned).toBe(30);
  });

  it("scores zero when no JSON-LD exists", () => {
    expect(analyzeStructuredData(bad(), "other").earned).toBe(0);
  });
});

describe("analyzeContent", () => {
  it("rewards structured, factual content", () => {
    const report = analyzeContent(good());
    expect(report.earned).toBeGreaterThanOrEqual(20);
  });

  it("penalizes marketing-heavy, fact-light copy", () => {
    const report = analyzeContent(bad());
    const density = report.findings.find((f) => f.id === "content.factual-density");
    expect(density?.severity).toBe("fail");
    expect(report.earned).toBeLessThan(10);
  });
});

describe("analyzeIntegrity", () => {
  it("confirms structured/visible consistency and provenance", () => {
    expect(analyzeIntegrity(good(), "product").earned).toBe(20);
  });

  it("flags weak provenance and missing product on a bare page", () => {
    const report = analyzeIntegrity(bad(), "product");
    expect(report.earned).toBe(0);
    expect(report.findings.some((f) => f.id === "integrity.provenance" && f.severity === "fail")).toBe(true);
  });
});
