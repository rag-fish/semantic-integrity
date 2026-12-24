import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditFiles } from "../src/batch/fileBatch.js";
import { auditUrls } from "../src/batch/liveBatch.js";
import { batchExitCode, addToTally, newTally, summarize, type BatchItem } from "../src/batch/tally.js";
import { audit, auditSnapshot, PageLimitError } from "../src/index.js";
import { loadHtml, MAX_OPEN_ELEMENTS } from "../src/parse/loadHtml.js";
import { decodeHtml } from "../src/parse/decodeHtml.js";
import { parsePage } from "../src/parse/parsePage.js";
import { snapshotOf } from "./helpers.js";

const page = (body: string) => `<!doctype html><html><head><title>Deep page</title></head><body>${body}</body></html>`;
/** <html> and <body> are open around the page's own elements. */
const DEEPEST = MAX_OPEN_ELEMENTS - 2;
const FAST_MS = 5_000;

afterEach(() => vi.unstubAllGlobals());

describe("nesting limit", () => {
  it("audits a page at the limit, closed or not, and refuses one level more", () => {
    expect(parsePage(page(`${"<div>".repeat(DEEPEST)}deep`)).visibleText).toBe("deep");
    expect(parsePage(page(`${"<div>".repeat(DEEPEST)}deep${"</div>".repeat(DEEPEST)}`)).visibleText).toBe("deep");
    expect(() => parsePage(page("<div>".repeat(DEEPEST + 1)))).toThrow(PageLimitError);
  });

  it.each([
    ["div", "<div>".repeat(100_000)],
    ["span", "<span>".repeat(100_000)],
    ["svg", `<svg>${"<g>".repeat(100_000)}`],
    ["template", "<template>".repeat(100_000)],
    ["noscript contents", `<noscript>${"<div>".repeat(100_000)}</noscript>`],
  ])("refuses 100,000 nested %s quickly", { timeout: FAST_MS }, (_label, body) => {
    expect(() => auditSnapshot(snapshotOf(page(body)))).toThrow("nests more than 512 elements deep");
  });

  it.each([
    ["paragraphs without end tags", "<p>x".repeat(5_000)],
    ["list items without end tags", `<ul>${"<li>x".repeat(5_000)}</ul>`],
    ["void elements", "<br><img src=x>".repeat(5_000)],
    ["misnested formatting tags", "<b><p>x</b></p>".repeat(1_000)],
    ["table contents moved out of the table", "<table><b><tr><div>x</div></b></table>".repeat(1_000)],
  ])("does not count %s as nesting", (_label, body) => {
    expect(() => loadHtml(page(body))).not.toThrow();
  });
});

describe("encoding lookup", () => {
  it("decodes ISO-2022-JP text whose bytes look like unclosed tags", () => {
    // ESC $ B switches to two-byte kanji and ESC ( B back; "<R" is 社.
    const text = "\x1b$B" + "<R".repeat(2_000) + "\x1b(B";
    const bytes = Buffer.from(`<html><head><meta charset="iso-2022-jp"></head><body><p>${text}</p></body></html>`, "latin1");
    expect(parsePage(decodeHtml(bytes)).visibleText).toBe("社".repeat(2_000));
  });

  it("leaves refusing a deep page to the parse of the decoded text", { timeout: FAST_MS }, () => {
    const html = page("<div>".repeat(100_000));
    expect(decodeHtml(Buffer.from(html))).toBe(html);
  });
});

describe("a page over the limit in every mode", () => {
  const deep = page("<div>".repeat(100_000));
  const good = page("<h1>Fine</h1>");

  it("rejects a live audit with the error's own kind", { timeout: FAST_MS }, async () => {
    vi.stubGlobal("fetch", async () => new Response(deep));
    await expect(audit("https://a.example/", { delayMs: 0 })).rejects.toMatchObject({ name: "PageLimitError", kind: "too-deep" });
  });

  it("goes on with a live batch", { timeout: FAST_MS }, async () => {
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const { pathname } = new URL(input.toString());
      const body = pathname === "/deep" ? deep : pathname === "/good" ? good : null;
      return new Response(body, { status: body === null ? 404 : 200, headers: { "content-type": "text/html" } });
    });
    const items: BatchItem[] = [];
    const urls = [new URL("https://a.example/deep"), new URL("https://a.example/good")];
    for await (const item of auditUrls(urls, { delayMs: 0 })) items.push(item);
    expectOneRefused(items);
  });

  it("goes on with a file batch", { timeout: FAST_MS }, () => {
    const dir = mkdtempSync(join(tmpdir(), "nesting-"));
    try {
      const files = Object.entries({ "deep.html": deep, "good.html": good }).map(([name, html]) => {
        writeFileSync(join(dir, name), html);
        return { path: join(dir, name), relative: name };
      });
      expectOneRefused([...auditFiles(files, { baseUrl: "https://a.example/", site: {}, maxBytes: 5_000_000 })]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  function expectOneRefused(items: BatchItem[]) {
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ error: { kind: "too-deep", advisories: [] } });
    expect(items[0]).not.toHaveProperty("error.blocked");
    expect(items[1]).toHaveProperty("result");
    const tally = newTally();
    for (const item of items) addToTally(tally, item);
    expect(tally.rows[0]?.verdict).toBe("ERROR");
    expect(batchExitCode(summarize(tally, null))).toBe(2);
  }
});
