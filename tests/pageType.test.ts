import { describe, expect, it } from "vitest";
import { detectPageType } from "../src/analyze/detectPageType.js";
import { analyzeIntegrity } from "../src/analyze/analyzeIntegrity.js";
import { analyzeStructuredData } from "../src/analyze/analyzeStructuredData.js";
import { parsePage } from "../src/parse/parsePage.js";
import { auditSnapshot } from "../src/index.js";
import { loadFixture, snapshotFrom } from "./helpers.js";

const URL_ = "https://example.com/x";
const ld = (json: object) => `<html><head><script type="application/ld+json">${JSON.stringify(json)}</script></head><body></body></html>`;
const typeOf = (html: string, url = URL_) => detectPageType(parsePage(html), url).type;

describe("detectPageType (heuristic)", () => {
  it("reads JSON-LD @type first", () => {
    expect(typeOf(ld({ "@type": "Product", name: "x" }))).toBe("product");
    expect(typeOf(ld({ "@type": "BlogPosting" }))).toBe("article");
    expect(typeOf(ld({ "@type": "TechArticle" }))).toBe("docs");
    expect(typeOf(ld({ "@type": "CollectionPage" }))).toBe("category");
    expect(typeOf(ld({ "@type": "ItemList" }))).toBe("category");
  });

  it("treats three or more Product nodes as a category listing", () => {
    expect(typeOf(ld([{ "@type": "Product" }, { "@type": "Product" }, { "@type": "Product" }]))).toBe("category");
  });

  it("prefers JSON-LD over og:type and URL", () => {
    const html = `<html><head><meta property="og:type" content="article">
      <script type="application/ld+json">{"@type":"Product"}</script></head></html>`;
    expect(typeOf(html, "https://example.com/blog/x")).toBe("product");
  });

  it("falls back to og:type, then URL patterns", () => {
    expect(typeOf('<meta property="og:type" content="article">')).toBe("article");
    expect(typeOf("<p></p>", "https://example.com/docs/install")).toBe("docs");
    expect(typeOf("<p></p>", "https://docs.example.com/install")).toBe("docs");
    expect(typeOf("<p></p>", "https://example.com/blog/post")).toBe("article");
    expect(typeOf("<p></p>", "https://example.com/collections/bags")).toBe("category");
    expect(typeOf("<p></p>", "https://example.com/products/tote")).toBe("product");
  });

  it("returns other with a reason when nothing decides", () => {
    const result = detectPageType(parsePage("<p></p>"), "https://example.com/");
    expect(result).toEqual({ type: "other", signals: ["no page-type signal"], heuristic: true });
  });
});

describe("type-specific rubrics (ADR-0006)", () => {
  const article = () => parsePage(loadFixture("article-page.html"));

  it("scores an article on Article schema, headline and datePublished", () => {
    expect(analyzeStructuredData(article(), "article").earned).toBe(30);
    const integrity = analyzeIntegrity(article(), "article");
    expect(integrity).toMatchObject({ earned: 20, possible: 20 });
    expect(integrity.findings.map((f) => f.id)).toEqual([
      "integrity.name-match",
      "integrity.provenance",
      "integrity.date-published",
    ]);
  });

  it("drops checks that do not apply instead of scoring them zero", () => {
    expect(analyzeIntegrity(article(), "docs").possible).toBe(15);
    expect(analyzeIntegrity(article(), "category").possible).toBe(5);
    expect(analyzeIntegrity(article(), "other").possible).toBe(5);
  });

  it("would under-score the same article under the product rubric", () => {
    expect(analyzeStructuredData(article(), "product").earned).toBe(20);
    expect(analyzeIntegrity(article(), "product").earned).toBe(5);
  });

  it("still requires a named entity on 'other' pages", () => {
    expect(analyzeStructuredData(parsePage(loadFixture("bad-page.html")), "other").findings[1]?.severity).toBe("warn");
  });

  it("classifies and scores the article fixture end to end", () => {
    const result = auditSnapshot(snapshotFrom("article-page.html"));
    expect(result.pageType.type).toBe("article");
    expect(result.score.total).toBeGreaterThanOrEqual(90);
  });
});
