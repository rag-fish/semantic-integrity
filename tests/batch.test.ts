import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { collectFiles, DEFAULT_INCLUDE, globToRegExp, type CollectOptions } from "../src/batch/collectFiles.js";
import { assertOneOrigin, auditFiles, batchPageUrl, NO_PAGE_URL } from "../src/batch/fileBatch.js";
import { runBatch } from "../src/batch/runBatch.js";
import { batchExitCode, type BatchItem } from "../src/batch/tally.js";
import { urlForFile } from "../src/batch/urlForFile.js";
import { UsageError } from "../src/batch/usageError.js";
import { SCHEMA_VERSION } from "../src/types.js";
import { loadFixture } from "./helpers.js";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "site");
const OPTIONS: CollectOptions = { recursive: true, include: DEFAULT_INCLUDE, exclude: [], maxFiles: 1000 };
const relatives = (args: string[], options: Partial<CollectOptions> = {}) =>
  collectFiles(args, { ...OPTIONS, ...options }).map((file) => file.relative);

/** A scratch directory with node_modules, .git, a symlinked directory and a symlinked file. */
function scratchSite(): string {
  const root = mkdtempSync(join(tmpdir(), "si-batch-"));
  for (const dir of ["node_modules/pkg", ".git", "real", "drafts"]) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ["a.html", "node_modules/pkg/x.html", ".git/y.html", "real/b.html", "drafts/c.html", "UPPER.HTML"]) {
    writeFileSync(join(root, file), "<html><body>x</body></html>");
  }
  symlinkSync(join(root, "real"), join(root, "linked-dir"));
  symlinkSync(join(root, "a.html"), join(root, "linked.html"));
  return root;
}

describe("collectFiles", () => {
  it("walks a directory with -r for *.html/*.htm, sorted, skipping other files", () => {
    expect(relatives([SITE])).toEqual([
      "blog/2026/launch-notes.htm",
      "index.html",
      "products/tote.html",
      "promo/injected.html",
    ]);
  });

  it("refuses a directory without -r, with a hint", () => {
    expect(() => collectFiles([SITE], { ...OPTIONS, recursive: false })).toThrow(UsageError);
    expect(() => collectFiles([SITE], { ...OPTIONS, recursive: false })).toThrow(/is a directory; add -r \(--recursive\)/);
  });

  it("skips node_modules, .git and every symbolic link; matches extensions case-insensitively", () => {
    expect(relatives([scratchSite()])).toEqual(["a.html", "drafts/c.html", "real/b.html", "UPPER.HTML"]);
  });

  it("applies --include and --exclude globs (name globs, path globs, directory pruning)", () => {
    const root = scratchSite();
    expect(relatives([root], { exclude: ["drafts/**"] })).toEqual(["a.html", "real/b.html", "UPPER.HTML"]);
    expect(relatives([root], { exclude: ["drafts"] })).toEqual(["a.html", "real/b.html", "UPPER.HTML"]);
    expect(relatives([root], { include: ["real/*.html"] })).toEqual(["real/b.html"]);
    expect(relatives([SITE], { include: ["*.htm"] })).toEqual(["blog/2026/launch-notes.htm"]);
  });

  it("audits a file named on the command line whatever its extension", () => {
    const [file] = collectFiles([join(SITE, "assets/notes.txt")], OPTIONS, SITE);
    expect(file).toEqual({ path: join(SITE, "assets/notes.txt"), relative: "assets/notes.txt" });
  });

  it("refuses more than --max-files files", () => {
    expect(() => collectFiles([SITE], { ...OPTIONS, maxFiles: 3 })).toThrow(/more than 3 files to audit/);
  });

  it("reports a missing path as a usage error", () => {
    expect(() => collectFiles([join(SITE, "nope")], OPTIONS)).toThrow(UsageError);
  });
});

describe("globToRegExp", () => {
  it.each([
    ["*.html", "index.html", true],
    ["*.html", "blog/index.html", false],
    ["**/*.html", "index.html", true],
    ["**/*.html", "a/b/index.html", true],
    ["drafts/**", "drafts/x/y.html", true],
    ["page-?.html", "page-1.html", true],
    ["page-?.html", "page-10.html", false],
    ["a+b.html", "a+b.html", true],
  ])("%s ~ %s → %s", (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected);
  });
});

describe("urlForFile", () => {
  it.each([
    ["https://example.com", "products/tote.html", "https://example.com/products/tote.html"],
    ["https://example.com", "index.html", "https://example.com/"],
    ["https://example.com/", "blog/index.htm", "https://example.com/blog/"],
    ["https://example.com/docs", "guide/start.html", "https://example.com/docs/guide/start.html"],
    ["https://example.com", "summer sale/50%.html", "https://example.com/summer%20sale/50%25.html"],
  ])("%s + %s → %s", (base, relative, expected) => {
    expect(urlForFile(base, relative)).toBe(expected);
  });

  it("refuses paths that climb out of the mapped directory, and non-http bases", () => {
    expect(() => urlForFile("https://example.com", "../secret.html")).toThrow(/outside the directory/);
    expect(() => urlForFile("file:///etc", "a.html")).toThrow(/Unsupported protocol/);
  });
});

describe("file batch over the fixture site", () => {
  const files = () => collectFiles([SITE], OPTIONS);
  const items = (site = {}) => auditFiles(files(), { baseUrl: "https://example.com", site, maxBytes: 5_000_000 });

  async function run(source: Iterable<BatchItem>, format: "text" | "jsonl" = "text", failUnder: number | null = null) {
    let output = "";
    const summary = await runBatch(source, { format, details: false, failUnder, write: (chunk) => void (output += chunk) });
    return { summary, output };
  }

  it("summarizes pages, verdicts, scores and the most frequent findings", async () => {
    const { summary, output } = await run(items());
    expect(summary).toMatchObject({
      pages: 4,
      audited: 4,
      pass: 3,
      fail: 1,
      errors: 0,
      scores: { min: 9, median: 60, mean: 57.3, max: 100 },
      distribution: [
        { range: "0–19", pages: 1 },
        { range: "20–39", pages: 1 },
        { range: "40–59", pages: 0 },
        { range: "60–79", pages: 0 },
        { range: "80–100", pages: 2 },
      ],
    });
    // Offline without --llms-txt, llms.txt is "not checked", never a warning (0.2.1).
    expect(summary.topFindings.map((f) => f.id)).not.toContain("metadata.llmstxt");
    expect(batchExitCode(summary)).toBe(1);

    // Long absolute paths are shortened from the left ("…site/index.html").
    const rows = output.split("\n").filter((line) => / (PASS|FAIL|ERROR) /.test(line));
    expect(rows.map((row) => row.split(/\s{2,}/).slice(0, 2))).toEqual([
      [expect.stringMatching(/launch-notes\.htm$/), "article"],
      [expect.stringMatching(/site\/index\.html$/), "other"],
      [expect.stringMatching(/tote\.html$/), "product"],
      [expect.stringMatching(/injected\.html$/), "product"],
    ]);
    expect(rows.map((row) => row.split(/\s{2,}/).slice(2, 4))).toEqual([
      ["100", "PASS"],
      ["9", "PASS"],
      ["100", "PASS"],
      ["20", "FAIL"],
    ]);
    expect(output).toMatch(/^Batch audit: 4 page\(s\) — 3 PASS, 1 FAIL, 0 ERROR/);
    expect(output).toContain("FAIL (integrity gate): 1 · could not be audited: 0");
  });

  it("maps each file to its URL under --base-url", async () => {
    const urls = [...items()].map((item) => ("result" in item ? item.result.finalUrl : null));
    expect(urls).toEqual([
      "https://example.com/blog/2026/launch-notes.htm",
      "https://example.com/",
      "https://example.com/products/tote.html",
      "https://example.com/promo/injected.html",
    ]);
  });

  it("shares site-level files with every page", () => {
    const results = [...items({ llmsTxt: loadFixture("llms/valid.txt") })].flatMap((item) => ("result" in item ? [item.result] : []));
    expect(results).toHaveLength(4);
    for (const result of results) {
      expect(result.findings.find((f) => f.id === "metadata.llmstxt")?.severity).toBe("pass");
    }
  });

  it("writes one JSONL line per page and a final summary line", async () => {
    const { output } = await run(items(), "jsonl", 50);
    const lines = output.trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(lines.map((line) => line.type)).toEqual(["page", "page", "page", "page", "summary"]);
    expect(lines[0]).toMatchObject({
      source: join(SITE, "blog/2026/launch-notes.htm"),
      urlSource: "base-url",
      schemaVersion: SCHEMA_VERSION,
      verdict: "PASS",
    });
    expect(lines[4]).toMatchObject({
      type: "summary",
      fail: 1,
      failUnder: 50,
      belowFailUnder: 2,
      origins: [{ origin: "https://example.com", pages: 4 }],
    });
  });

  it("turns --fail-under into exit 1 and an unreadable file into exit 2", async () => {
    const passing = files().filter((file) => !file.path.includes("injected"));
    const audit = (list = passing) => auditFiles(list, { baseUrl: "https://example.com", site: {}, maxBytes: 5_000_000 });
    expect(batchExitCode((await run(audit())).summary)).toBe(0);
    expect(batchExitCode((await run(audit(), "text", 50)).summary)).toBe(1);

    const missing = [...passing, { path: join(SITE, "gone.html"), relative: "gone.html" }];
    const { summary, output } = await run(audit(missing));
    expect(summary.errors).toBe(1);
    expect(batchExitCode(summary)).toBe(2);
    expect(output).toMatch(/gone\.html\s+—\s+—\s+ERROR\s+—\s+io: ENOENT/);
  });

  it("refuses an oversized file without reading it", () => {
    const [item] = auditFiles(files().slice(0, 1), { baseUrl: "https://example.com", site: {}, maxBytes: 10 });
    expect(item).toMatchObject({ error: { kind: "too-large" } });
  });

  it("streams: a file is read only when its turn comes", () => {
    const root = mkdtempSync(join(tmpdir(), "si-stream-"));
    writeFileSync(join(root, "a.html"), "<html><body>first</body></html>");
    const pages = auditFiles(
      [
        { path: join(root, "a.html"), relative: "a.html" },
        { path: join(root, "b.html"), relative: "b.html" },
      ],
      { baseUrl: "https://example.com", site: {}, maxBytes: 5_000_000 },
    );
    expect(pages.next().value).toHaveProperty("result");
    // b.html does not exist yet; creating it now proves nothing was read ahead.
    writeFileSync(join(root, "b.html"), "<html><body>second</body></html>");
    expect(pages.next().value).toHaveProperty("result");
  });
});

describe("file batch without --base-url", () => {
  const MULTISITE = join(dirname(fileURLToPath(import.meta.url)), "fixtures/multisite");
  const items = () => [...auditFiles(collectFiles([MULTISITE], OPTIONS), { site: {}, maxBytes: 5_000_000 })];

  it("audits each page as its own absolute canonical URL and skips pages without one", () => {
    const outcomes = items().map((item) => [
      relative(MULTISITE, item.source),
      "result" in item ? item.result.finalUrl : `${item.error.kind}: ${item.error.message}`,
    ]);
    expect(outcomes).toEqual([
      ["journal-b/field-notes.html", "https://journal-b.example/articles/field-notes-on-linen"],
      ["no-canonical.html", `skipped: ${NO_PAGE_URL}`],
      ["relative-canonical.html", `skipped: ${NO_PAGE_URL}`],
      ["shop-a/kettle.html", "https://shop-a.example/products/enamel-kettle"],
    ]);
  });

  it("reports where each URL came from and counts pages per origin", async () => {
    let output = "";
    const write = (chunk: string) => void (output += chunk);
    const summary = await runBatch(items(), { format: "jsonl", details: false, failUnder: null, write });
    const lines = output.trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(lines.map((line) => [line.type, line.urlSource ?? null])).toEqual([
      ["page", "canonical"],
      ["error", null],
      ["error", null],
      ["page", "canonical"],
      ["summary", null],
    ]);
    expect(summary.origins).toEqual([
      { origin: "https://journal-b.example", pages: 1 },
      { origin: "https://shop-a.example", pages: 1 },
    ]);
  });

  it("prefers the --base-url mapping over the canonical", () => {
    const file = { path: join(MULTISITE, "shop-a/kettle.html"), relative: "shop-a/kettle.html" };
    expect(batchPageUrl(file, loadFixture("multisite/shop-a/kettle.html"), "https://mirror.example")).toEqual({
      url: "https://mirror.example/shop-a/kettle.html",
      source: "base-url",
    });
  });
});

describe("site files in a batch without --base-url", () => {
  const MULTISITE = join(dirname(fileURLToPath(import.meta.url)), "fixtures/multisite");
  const all = () => collectFiles([MULTISITE], OPTIONS);

  it("refuses site files when the pages' canonicals span several origins", () => {
    expect(() => assertOneOrigin(all(), 5_000_000, ["--llms-txt"])).toThrow(UsageError);
    expect(() => assertOneOrigin(all(), 5_000_000, ["--llms-txt", "--robots-txt"])).toThrow(
      "site files (--llms-txt, --robots-txt) describe one site, but these pages come from 2 origins " +
        "(https://journal-b.example, https://shop-a.example); audit each site separately, or pass --base-url",
    );
  });

  it("accepts them for one origin; pages without a URL do not count", () => {
    const oneSite = all().filter((file) => !file.relative.startsWith("journal-b/"));
    expect(() => assertOneOrigin(oneSite, 5_000_000, ["--llms-txt"])).not.toThrow();
  });
});
