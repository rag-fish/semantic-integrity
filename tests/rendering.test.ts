import { describe, expect, it } from "vitest";
import { parsePage } from "../src/parse/parsePage.js";
import { auditSnapshot } from "../src/index.js";
import { loadFixture, snapshotFrom } from "./helpers.js";

describe("rendering hint (CSR/SPA detection)", () => {
  it("flags an empty SPA shell as client-rendered", () => {
    const parsed = parsePage(loadFixture("spa-page.html"));
    expect(parsed.renderingHint.likelyClientRendered).toBe(true);
    expect(parsed.renderingHint.signals.join(" ")).toMatch(/__NEXT_DATA__/);
  });

  it("does not flag a content-rich, server-rendered page", () => {
    const parsed = parsePage(loadFixture("good-page.html"));
    expect(parsed.renderingHint.likelyClientRendered).toBe(false);
  });

  it("does not flag a framework page that ships real content (SSR)", () => {
    // Has a Next.js marker, but the body is full of server-rendered text.
    const html = `<html><head><title>SSR</title></head><body>
      <div id="root"><h1>Taurillon Leather Tote</h1>
      <p>Crafted in France from taurillon leather. 32cm wide, 1.1kg, 1850 EUR.
      Full-grain leather, brass hardware, cotton lining. Ships in 30 days with
      free returns. Handmade by our atelier in Paris using traditional methods
      passed down over decades of careful craftsmanship and attention. Each bag
      is cut, stitched, and finished by a single artisan, then inspected twice
      before it leaves the workshop. The leather develops a rich patina over
      years of daily use, and every piece carries a unique serial number.</p></div>
      <script id="__NEXT_DATA__" type="application/json">{"props":{}}</script>
      </body></html>`;
    expect(parsePage(html).renderingHint.likelyClientRendered).toBe(false);
  });

  it("does not flag a short page that has no framework markers", () => {
    const parsed = parsePage(loadFixture("bad-page.html"));
    expect(parsed.renderingHint.likelyClientRendered).toBe(false);
  });
});

describe("advisories", () => {
  it("emits a CSR advisory for an SPA shell without changing scoring shape", () => {
    const result = auditSnapshot(snapshotFrom("spa-page.html"));
    expect(result.advisories.length).toBe(1);
    expect(result.advisories[0]).toMatch(/client-rendered/i);
    // Advisory is non-scoring: the score is still computed normally.
    expect(result.score.total).toBeGreaterThanOrEqual(0);
  });

  it("emits no advisories for a normal page", () => {
    const result = auditSnapshot(snapshotFrom("good-page.html"));
    expect(result.advisories).toEqual([]);
  });
});
