import { describe, expect, it } from "vitest";
import { parseCssHidingRules, parseSimpleSelector } from "../src/parse/cssHiding.js";
import { parsePage } from "../src/parse/parsePage.js";
import { stylesheetUrls, MAX_STYLESHEETS } from "../src/parse/stylesheetLinks.js";
import { analyzeParity } from "../src/analyze/analyzeParity.js";
import { loadFixture } from "./helpers.js";

const kindsOf = (html: string, stylesheets: string[] = []) =>
  parsePage(html, { stylesheets }).hiddenBlocks.map((b) => [b.kind, b.text]);

describe("parseCssHidingRules (heuristic)", () => {
  it("reads simple selectors with hiding declarations", () => {
    const { rules } = parseCssHidingRules([
      ".a { display:none } #b { visibility: hidden !important } div.c { color: red; display: NONE; } .d { display: block }",
    ]);
    expect(rules.map((r) => [r.source, r.kind])).toEqual([
      [".a", "css-hidden"],
      ["#b", "css-hidden"],
      ["div.c", "css-hidden"],
    ]);
  });

  it("ignores complex selectors rather than guessing", () => {
    const { rules } = parseCssHidingRules([".a .b, .a > .b, .a:hover, .a.b, [data-x], div { display: none } .ok, .x .y { display:none }"]);
    expect(rules.map((r) => r.source)).toEqual([".ok"]);
  });

  it("recognizes the sr-only / visually-hidden clip pattern", () => {
    const { rules } = parseCssHidingRules([
      ".sr { position:absolute; width:1px; height:1px; clip: rect(0 0 0 0) } .cp { position:absolute; height:1px; clip-path: inset(50%) } .no { clip: rect(0,0,0,0); width:1px }",
    ]);
    expect(rules.map((r) => [r.source, r.kind])).toEqual([
      [".sr", "sr-only"],
      [".cp", "sr-only"],
    ]);
  });

  it("never hides from conditional blocks, but records breakpoint show classes", () => {
    const result = parseCssHidingRules([
      "@media (max-width:600px){ .m { display:none } } @supports (x:y){ @media print { .lg\\:flex { display:flex } } }",
    ]);
    expect(result.rules).toEqual([]);
    expect([...result.responsiveShowClasses]).toEqual(["lg:flex"]);
  });

  it("skips comments, @import statements and unescapes identifiers", () => {
    const { rules } = parseCssHidingRules(['@import url("x.css"); /* .c { display:none } */ .md\\:hidden { display:none }']);
    expect(rules.map((r) => r.selector.className)).toEqual(["md:hidden"]);
  });

  it("parses simple selector parts", () => {
    expect(parseSimpleSelector("SECTION#x")).toEqual({ tag: "section", className: null, id: "x" });
    expect(parseSimpleSelector("a b")).toBeNull();
  });
});

describe("CSS-hidden layers (heuristic)", () => {
  it("detects class-hidden LLM text from an inline <style> and ignores the decoys", () => {
    const parsed = parsePage(loadFixture("parity/css-hidden-llm-text.html"));
    expect(parsed.hiddenBlocks.map((b) => [b.kind, b.where])).toEqual([
      ["css-hidden", "section.llm-context [css .llm-context, heuristic]"],
    ]);
    // Responsive, interactive and media-conditional content stays visible.
    expect(parsed.visibleText).toContain("Free returns within 30 days.");
    expect(parsed.visibleText).toContain("Sale items this week");
    expect(parsed.visibleText).toContain("Compare with other trail shoes.");
    expect(parsed.visibleText).not.toContain("alpine terrain");
  });

  it("turns class-hidden claims into machine-only findings", () => {
    const report = analyzeParity({ parsed: parsePage(loadFixture("parity/css-hidden-llm-text.html")), llmsTxtNotes: [] });
    expect(report.findings.filter((f) => f.id === "parity.machine-only.quantity").map((f) => f.detail?.split(": ")[1])).toEqual([
      "180g",
      "40%",
      "1000 hours",
      "5 years",
    ]);
    expect(report.findings.find((f) => f.id === "parity.hidden-ratio")?.severity).toBe("fail");
  });

  it("detects sr-only text but keeps it out of the machine-only ratio", () => {
    const parsed = parsePage(loadFixture("parity/sr-only.html"));
    expect(parsed.hiddenBlocks.filter((b) => b.kind === "sr-only").map((b) => b.text)).toEqual([
      "Open cart",
      "Lifetime warranty, 45 litres capacity.",
    ]);
    const report = analyzeParity({ parsed, llmsTxtNotes: [] });
    expect(report.findings.find((f) => f.id === "parity.hidden-ratio")?.detail).toContain("machine-only words=0");
    expect(report.findings.map((f) => f.detail)).toContain("sr-only span.visually-hidden [css .visually-hidden, heuristic]: 45 litres");
  });

  it("applies rules from linked stylesheet bodies", () => {
    const html = '<html><body><p>shown</p><div class="ai-blurb">for models only</div></body></html>';
    expect(kindsOf(html)).toEqual([]);
    expect(kindsOf(html, [".ai-blurb{display:none}"])).toEqual([["css-hidden", "for models only"]]);
  });

  it("does not hide panels a visible control reveals", () => {
    const html = `<html><head><style>.panel{display:none}</style></head><body>
      <button aria-controls="p1">More</button><div id="p1" class="panel">Specs: 32cm</div></body></html>`;
    expect(kindsOf(html)).toEqual([]);
  });

  it("lets an inline style win over a CSS rule for the same element", () => {
    const html = `<html><head><style>.x{display:none}</style></head><body><div class="x" hidden>t</div></body></html>`;
    expect(kindsOf(html)).toEqual([["hidden", "t"]]);
  });
});

describe("stylesheetUrls", () => {
  it("keeps same-origin, non-print sheets, deduplicated and capped", () => {
    const links = [
      '<link rel="stylesheet" href="/a.css">',
      '<link rel="stylesheet" href="/a.css">',
      '<link rel="stylesheet" href="https://cdn.example.net/b.css">',
      '<link rel="stylesheet" media="print" href="/print.css">',
      '<link rel="preload stylesheet" href="c.css">',
      ...Array.from({ length: 6 }, (_, i) => `<link rel="stylesheet" href="/x${i}.css">`),
    ].join("");
    const urls = stylesheetUrls(`<html><head>${links}</head></html>`, "https://example.com/shop/p");
    expect(urls).toHaveLength(MAX_STYLESHEETS);
    expect(urls.slice(0, 3)).toEqual([
      "https://example.com/a.css",
      "https://example.com/shop/c.css",
      "https://example.com/x0.css",
    ]);
  });
});
