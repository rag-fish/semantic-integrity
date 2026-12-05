import { describe, expect, it } from "vitest";
import { allLinks, parseLlmsTxt } from "../src/parse/parseLlmsTxt.js";
import { analyzeLlmsTxt } from "../src/analyze/analyzeLlmsTxt.js";
import { loadFixture, snapshotFrom } from "./helpers.js";

const FILE_URL = "https://example.com/llms.txt";

function snapshotWithLlms(body: string, overrides = {}) {
  return snapshotFrom("good-page.html", {
    llmsTxt: { present: true, url: FILE_URL, statusCode: 200, body },
    ...overrides,
  });
}

describe("parseLlmsTxt", () => {
  it("reads title, summary, base URL, sections and links", () => {
    const doc = parseLlmsTxt(loadFixture("llms/valid.txt"), FILE_URL);
    expect(doc.title).toBe("Maison Example");
    expect(doc.summary).toMatch(/^Handcrafted leather goods/);
    expect(doc.baseUrl).toBe("https://example.com/docs/");
    expect(doc.sections.map((s) => s.title)).toEqual(["Products", "Company"]);
    expect(allLinks(doc)[0]?.notes).toBe("32cm wide, 1850 EUR, full-grain leather");
  });

  it("resolves relative links against Base URL, as the spec allows", () => {
    const links = allLinks(parseLlmsTxt(loadFixture("llms/valid.txt"), FILE_URL));
    expect(links.map((l) => l.resolvedUrl)).toEqual([
      "https://example.com/products/taurillon-tote.md",
      "https://example.com/docs/care.md",
      "https://example.com/about.md",
    ]);
  });

  it("resolves relative links against the file URL when there is no Base URL", () => {
    const doc = parseLlmsTxt("# T\n\n## Docs\n\n- [Guide](guide.md)\n", "https://example.com/docs/llms.txt");
    expect(allLinks(doc)[0]?.resolvedUrl).toBe("https://example.com/docs/guide.md");
  });

  it("ignores headings inside code fences", () => {
    const doc = parseLlmsTxt("# T\n\n```\n# not a title\n## not a section\n```\n", FILE_URL);
    expect(doc.extraH1Count).toBe(0);
    expect(doc.sections).toHaveLength(0);
  });

  it("takes only the blockquote right after the H1 as the summary", () => {
    const doc = parseLlmsTxt("# T\n\nIntro.\n\n> not a summary\n", FILE_URL);
    expect(doc.summary).toBeNull();
  });

  it("records structural problems", () => {
    const doc = parseLlmsTxt(loadFixture("llms/invalid.txt"), FILE_URL);
    expect(doc.contentBeforeTitle).toBe(true);
    expect(doc.extraH1Count).toBe(1);
    expect(doc.sections[0]?.malformedItems).toBe(1);
    expect(allLinks(doc)[0]?.resolvedUrl).toBeNull();
  });
});

describe("analyzeLlmsTxt", () => {
  const ids = (findings: { id: string }[]) => findings.map((f) => f.id);

  it("passes a conformant file", () => {
    const findings = analyzeLlmsTxt(snapshotWithLlms(loadFixture("llms/valid.txt")));
    expect(ids(findings)).toEqual(["standards.llmstxt.structure"]);
    expect(findings.every((f) => f.category === "standards")).toBe(true);
  });

  it("flags every structural problem in an invalid file", () => {
    const findings = analyzeLlmsTxt(snapshotWithLlms(loadFixture("llms/invalid.txt")));
    expect(ids(findings)).toEqual([
      "standards.llmstxt.h1-first",
      "standards.llmstxt.h1-reserved",
      "standards.llmstxt.empty-section",
      "standards.llmstxt.list-item",
      "standards.llmstxt.link-unresolvable",
      "standards.llmstxt.summary",
    ]);
  });

  it("fails a file with no H1", () => {
    const findings = analyzeLlmsTxt(snapshotWithLlms("Just text.\n"));
    expect(findings.find((f) => f.id === "standards.llmstxt.h1")?.severity).toBe("fail");
  });

  it("detects an HTML page served at /llms.txt", () => {
    const findings = analyzeLlmsTxt(snapshotWithLlms(loadFixture("llms/html-soft404.txt")));
    expect(ids(findings)).toEqual(["standards.llmstxt.html"]);
  });

  it("reports broken links from the reachability probe", () => {
    const findings = analyzeLlmsTxt(
      snapshotWithLlms(loadFixture("llms/valid.txt"), {
        llmsLinkChecks: [
          { url: "https://example.com/about.md", statusCode: 200, ok: true },
          { url: "https://example.com/docs/care.md", statusCode: 404, ok: false },
        ],
      }),
    );
    const broken = findings.find((f) => f.id === "standards.llmstxt.link-broken");
    expect(broken?.detail).toContain("care.md (404)");
  });

  it("notes llms-full.txt as a convention, not a requirement", () => {
    const findings = analyzeLlmsTxt(
      snapshotFrom("good-page.html", {
        llmsFullTxt: { url: "https://example.com/llms-full.txt", statusCode: 200 },
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("info");
    expect(findings[0]?.message).toMatch(/not defined by the llms.txt spec/);
  });

  it("emits nothing when llms.txt is absent", () => {
    expect(analyzeLlmsTxt(snapshotFrom("good-page.html"))).toEqual([]);
  });
});
