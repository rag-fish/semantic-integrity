import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditFiles } from "../src/batch/fileBatch.js";
import { auditUrls } from "../src/batch/liveBatch.js";
import type { BatchItem } from "../src/batch/tally.js";
import { audit, auditSnapshot, PageLimitError } from "../src/index.js";
import { decodeHtml } from "../src/parse/decodeHtml.js";
import { loadHtml, MAX_COPIED_MARKUP } from "../src/parse/loadHtml.js";
import { parsePage } from "../src/parse/parsePage.js";
import { snapshotOf } from "./helpers.js";

const page = (body: string) => `<!doctype html><html><head><title>Copies</title></head><body>${body}</body></html>`;
const FAST_MS = 5_000;

/** Each `<p>x` after the first copies one `<b title="…">` of `length` characters. */
function copying(times: number, length: number): string {
  const value = "v".repeat(length - "<b>".length - "title".length - 1);
  return `<p><b title="${value}">${"<p>x".repeat(times)}`;
}
const TAG_LENGTH = 1_000;
const MOST_COPIES = MAX_COPIED_MARKUP / TAG_LENGTH;

const manyTags = `<p>${Array.from({ length: 500 }, (_, i) => `<b a${i}>`).join("")}${"<p>x".repeat(12_000)}`;
const TOO_MANY = "copy more than 1,000,000 characters of markup";

afterEach(() => vi.unstubAllGlobals());

describe("copied markup limit", () => {
  // Also fails if parse5 stops giving a copy the attribute array of its original.
  it("audits a page at the limit and refuses one copy more", () => {
    expect(loadHtml(page(copying(MOST_COPIES, TAG_LENGTH)))("b")).toHaveLength(MOST_COPIES + 1);
    expect(() => loadHtml(page(copying(MOST_COPIES + 1, TAG_LENGTH)))).toThrow(PageLimitError);
  });

  it("counts the copies made when formatting tags are closed in the wrong order", () => {
    const value = "v".repeat(100_000);
    expect(() => loadHtml(page(`<b title="${value}"><p>x</b></p>`.repeat(11)))).toThrow(TOO_MANY);
  });

  it.each([
    ["500 unclosed tags", manyTags],
    ["one tag with 1,000 attributes", `<p><b ${Array.from({ length: 1_000 }, (_, i) => `a${i}`).join(" ")}>${"<p>x".repeat(20_000)}`],
    ["one tag with a 100 KB attribute", copying(40_000, 100_000)],
    ["noscript contents", `<noscript>${manyTags}</noscript>`],
    ["template contents", `<template>${copying(5_000, 100_000)}</template>`],
  ])("refuses copies of %s quickly", { timeout: FAST_MS }, (_label, body) => {
    expect(() => auditSnapshot(snapshotOf(page(body)))).toThrow(TOO_MANY);
  });

  it("counts a page and its noscript blocks together, and each page from zero", () => {
    const block = `<noscript>${copying(MOST_COPIES / 2, TAG_LENGTH)}</noscript>`;
    expect(() => parsePage(page(block.repeat(2)))).not.toThrow();
    expect(() => parsePage(page(block.repeat(2)))).not.toThrow();
    expect(() => parsePage(page(block.repeat(3)))).toThrow(TOO_MANY);
    expect(() => parsePage(page(block.repeat(2) + copying(1, TAG_LENGTH)))).toThrow(TOO_MANY);
  });

  it("does not count tags written in the page", () => {
    const html = page(`<b title="${"v".repeat(100)}">x</b>`.repeat(20_000));
    expect(html.length).toBeGreaterThan(2 * MAX_COPIED_MARKUP);
    expect(loadHtml(html)("b")).toHaveLength(20_000);
  });

  it("audits a long page with a few unclosed font tags", () => {
    const fonts = '<font size="3" color="red" face="a">'.repeat(3);
    expect(parsePage(page(`<p>${fonts}${"<p>word".repeat(5_000)}`)).visibleText).toContain("word word");
  });

  it("leaves refusing the page to the parse of the decoded text", { timeout: FAST_MS }, () => {
    expect(decodeHtml(Buffer.from(page(manyTags)))).toBe(page(manyTags));
  });
});

describe("a page over the copied markup limit in every mode", () => {
  const bad = page(manyTags);
  const good = page("<h1>Fine</h1>");

  it("rejects a live audit with the error's own kind", { timeout: FAST_MS }, async () => {
    vi.stubGlobal("fetch", async () => new Response(bad));
    await expect(audit("https://a.example/", { delayMs: 0 })).rejects.toMatchObject({
      name: "PageLimitError",
      kind: "too-many-copies",
    });
  });

  it("goes on with a live batch", { timeout: FAST_MS }, async () => {
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const { pathname } = new URL(input.toString());
      const body = pathname === "/bad" ? bad : pathname === "/good" ? good : null;
      return new Response(body, { status: body === null ? 404 : 200, headers: { "content-type": "text/html" } });
    });
    const items: BatchItem[] = [];
    const urls = [new URL("https://a.example/bad"), new URL("https://a.example/good")];
    for await (const item of auditUrls(urls, { delayMs: 0 })) items.push(item);
    expectOneRefused(items);
  });

  it("goes on with a file batch", { timeout: FAST_MS }, () => {
    const dir = mkdtempSync(join(tmpdir(), "copies-"));
    try {
      const files = Object.entries({ "bad.html": bad, "good.html": good }).map(([name, html]) => {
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
    expect(items[0]).toMatchObject({ error: { kind: "too-many-copies", advisories: [] } });
    expect(items[0]).not.toHaveProperty("error.blocked");
    expect(items[1]).toHaveProperty("result");
  }
});
