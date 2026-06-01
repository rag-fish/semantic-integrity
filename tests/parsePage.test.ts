import { describe, expect, it } from "vitest";
import { parsePage } from "../src/parse/parsePage.js";
import { loadFixture } from "./helpers.js";

describe("parsePage", () => {
  it("extracts metadata from a well-formed page", () => {
    const parsed = parsePage(loadFixture("good-page.html"));
    expect(parsed.title).toBe("Taurillon Leather Tote — Maison Example");
    expect(parsed.metaDescription).toContain("taurillon leather");
    expect(parsed.canonicalUrl).toBe("https://example.com/products/taurillon-tote");
    expect(parsed.robots).toBe("index, follow");
  });

  it("collects headings and JSON-LD blocks", () => {
    const parsed = parsePage(loadFixture("good-page.html"));
    expect(parsed.headings.some((h) => h.level === 1)).toBe(true);
    expect(parsed.headings.filter((h) => h.level === 2).length).toBeGreaterThanOrEqual(2);
    expect(parsed.jsonLd.length).toBe(1); // one @graph block
  });

  it("detects a visible FAQ via <details> accordions", () => {
    const parsed = parsePage(loadFixture("good-page.html"));
    expect(parsed.faqVisible).toBe(true);
  });

  it("excludes script content from visible text", () => {
    const parsed = parsePage(loadFixture("good-page.html"));
    expect(parsed.visibleText).not.toContain("application/ld+json");
    expect(parsed.visibleText).toContain("taurillon leather");
  });

  it("ignores malformed JSON-LD instead of throwing", () => {
    const html = `<html><head>
      <script type="application/ld+json">{ not valid json }</script>
    </head><body><h1>x</h1></body></html>`;
    expect(() => parsePage(html)).not.toThrow();
    expect(parsePage(html).jsonLd.length).toBe(0);
  });
});
