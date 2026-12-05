import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadFixture } from "./helpers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Run the CLI from source with tsx. Offline: every case here reads HTML from stdin. */
function cli(args: string[], input: string) {
  const result = spawnSync(process.execPath, ["--import", "tsx", join(root, "src/cli.ts"), ...args], {
    cwd: root,
    input,
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("CLI --stdin", { timeout: 30_000 }, () => {
  it("audits piped HTML, resolving against --url", () => {
    const { status, stdout } = cli(["--stdin", "--url", "https://example.com/products/tote", "--json"], loadFixture("good-page.html"));
    expect(status).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.finalUrl).toBe("https://example.com/products/tote");
    expect(result.score.total).toBe(100);
  });

  it("refuses a target together with --stdin", () => {
    const { status, stderr } = cli(["https://example.com/", "--stdin"], "<html></html>");
    expect(status).toBe(2);
    expect(stderr).toMatch(/--stdin reads the page from standard input/);
  });

  it("applies --max-bytes to standard input", () => {
    const { status, stderr } = cli(["--stdin", "--max-bytes", "100"], "x".repeat(1000));
    expect(status).toBe(2);
    expect(stderr).toMatch(/exceeds the 100 byte limit/);
  });
});

describe("CLI file batch", { timeout: 30_000 }, () => {
  const SITE = "tests/fixtures/site";

  it("exits 1 when any page has verdict FAIL, printing the summary table", () => {
    const { status, stdout } = cli(["--file", "-r", SITE, "--base-url", "https://example.com"], "");
    expect(status).toBe(1);
    expect(stdout).toMatch(/^Batch audit: 4 page\(s\) — 3 PASS, 1 FAIL, 0 ERROR/);
    expect(stdout).toMatch(/Most frequent findings \(pages\): content\./);
  });

  it("exits 0 for a passing batch and prints full reports with --details", () => {
    const args = ["--file", "-r", SITE, "--exclude", "promo/**", "--base-url", "https://example.com", "--details"];
    const { status, stdout } = cli(args, "");
    expect(status).toBe(0);
    expect(stdout.match(/^=== /gm)).toHaveLength(3);
    expect(stdout).toContain("LLM Readiness Score: 100/100");
  });

  it("streams JSONL: one line per page, then the summary", () => {
    const { stdout } = cli(["--file", "-r", SITE, "--base-url", "https://example.com", "--format", "jsonl"], "");
    const types = stdout.trimEnd().split("\n").map((line) => JSON.parse(line).type);
    expect(types).toEqual(["page", "page", "page", "page", "summary"]);
  });

  it.each([
    ["a directory without -r", ["--file", SITE, "--base-url", "https://example.com"], /add -r \(--recursive\)/],
    ["--url in a batch", ["--file", "-r", SITE, "--url", "https://example.com/"], /for a batch use --base-url/],
    ["--format json in a batch", ["--file", "-r", SITE, "--base-url", "https://e.com", "--format", "json"], /use --format jsonl/],
    ["an unknown option", ["--file", "x.html", "--no-such-flag"], /unknown option/],
    ["an invalid --fail-under", ["--file", "-r", SITE, "--fail-under", "200"], /between 0 and 100/],
  ])("exits 2 on %s", (_label, args, message) => {
    const { status, stderr } = cli(args, "");
    expect(status).toBe(2);
    expect(stderr).toMatch(message);
  });
});

describe("CLI live batch usage errors (no request is made)", { timeout: 30_000 }, () => {
  const list = (text: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "si-urls-")), "urls.txt");
    writeFileSync(path, text);
    return path;
  };

  it.each([
    ["cross-origin URLs", ["--urls", list("https://a.example/\nhttps://b.example/")], /--allow-cross-origin/],
    ["--urls with a target", ["https://a.example/", "--urls", list("https://a.example/")], /give no other targets/],
    ["an invalid line", ["--urls", list("https://a.example/\nftp://a.example/x")], /--urls line 2/],
    ["a missing list file", ["--urls", "/nonexistent/urls.txt"], /ENOENT/],
  ])("exits 2 on %s", (_label, args, message) => {
    const { status, stderr } = cli(args, "");
    expect(status).toBe(2);
    expect(stderr).toMatch(message);
  });
});

describe("CLI --file without --url", { timeout: 30_000 }, () => {
  it("audits the page as its canonical URL and reports the source", () => {
    const { status, stdout } = cli(["--file", "tests/fixtures/realworld/product-group.html", "--json"], "");
    expect(status).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.finalUrl).toBe("https://shop.example.com/products/linen-shirt");
    expect(result.advisories[0]).toMatch(/taken from <link rel="canonical">/);
  });
});

describe("CLI file batch of saved pages from several sites, without --base-url", { timeout: 30_000 }, () => {
  const MULTISITE = "tests/fixtures/multisite";

  it("audits each page as its canonical URL, skips pages without one, and exits 2", () => {
    const { status, stdout } = cli(["--file", "-r", MULTISITE], "");
    expect(status).toBe(2);
    const lines = stdout.split("\n");
    expect(lines[0]).toBe("Batch audit: 4 page(s) — 2 PASS, 0 FAIL, 2 ERROR");
    expect(lines.slice(2, 8)).toEqual([
      "Page                                              Type      Score  Verdict  URL from   Top findings",
      "---------------------------------------------------------------------------------------------------------------------------------------------------------------",
      "…s/fixtures/multisite/journal-b/field-notes.html  article      81  PASS     canonical  content.factual-density, structured.richness, content.faq",
      "tests/fixtures/multisite/no-canonical.html        —             —  ERROR    —          skipped: no URL: add --base-url (the page has no absolute <link rel=\"ca…",
      "tests/fixtures/multisite/relative-canonical.html  —             —  ERROR    —          skipped: no URL: add --base-url (the page has no absolute <link rel=\"ca…",
      "tests/fixtures/multisite/shop-a/kettle.html       product      76  PASS     canonical  content.factual-density, structured.richness, content.sections",
    ]);
    expect(stdout).toContain("Pages per origin: https://journal-b.example ×1, https://shop-a.example ×1");
    expect(stdout).toContain("FAIL (integrity gate): 0 · could not be audited: 2");
  });

  it("refuses site files for pages from several origins", () => {
    const { status, stderr } = cli(["--file", "-r", MULTISITE, "--robots-txt", "tests/fixtures/robots/allow-all.txt"], "");
    expect(status).toBe(2);
    expect(stderr).toMatch(/site files \(--robots-txt\) describe one site, but these pages come from 2 origins/);
  });

  it("accepts site files once --base-url puts every page on one origin", () => {
    const args = ["--file", "-r", MULTISITE, "--base-url", "https://mirror.example", "--robots-txt", "tests/fixtures/robots/allow-all.txt"];
    const { status, stdout } = cli(args, "");
    expect(status).toBe(0);
    expect(stdout).toContain("Pages per origin: https://mirror.example ×4");
  });
});
