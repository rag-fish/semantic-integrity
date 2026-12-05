import { afterEach, describe, expect, it, vi } from "vitest";
import { auditUrls, parseUrlList } from "../src/batch/liveBatch.js";
import { runBatch } from "../src/batch/runBatch.js";
import { batchExitCode, type BatchItem } from "../src/batch/tally.js";
import { UsageError } from "../src/batch/usageError.js";
import { loadFixture } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const LIST = { allowCrossOrigin: false, maxUrls: 1000 };

describe("parseUrlList", () => {
  it("reads one URL per line, skipping blanks, # comments and duplicates", () => {
    const urls = parseUrlList("# shop\nhttps://a.example/p1\n\n  https://a.example/p2  \nhttps://a.example/p1\n", LIST);
    expect(urls.map(String)).toEqual(["https://a.example/p1", "https://a.example/p2"]);
  });

  it("keeps a batch on one origin unless --allow-cross-origin", () => {
    const text = "https://a.example/p1\nhttps://b.example/p2";
    expect(() => parseUrlList(text, LIST)).toThrow(/line 2: https:\/\/b\.example differs from https:\/\/a\.example/);
    expect(parseUrlList(text, { ...LIST, allowCrossOrigin: true })).toHaveLength(2);
  });

  it.each([
    ["an invalid URL, with its line number", "https://a.example/\nnot a url", /--urls line 2: Invalid URL/],
    ["a non-http URL", "file:///etc/passwd", /Unsupported protocol/],
    ["an empty list", "# nothing\n", /lists no URL/],
    ["too many URLs", "https://a.example/1\nhttps://a.example/2\nhttps://a.example/3", /more than 2 URLs/],
  ])("rejects %s", (_label, text, message) => {
    expect(() => parseUrlList(text, { ...LIST, maxUrls: 2 })).toThrow(UsageError);
    expect(() => parseUrlList(text, { ...LIST, maxUrls: 2 })).toThrow(message);
  });
});

/** URL → status/body table; records every request and every pause. */
function stubSite(routes: Record<string, { status?: number; body?: string }>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = input.toString();
    calls.push(url);
    const route = routes[url];
    if (route === undefined) throw new TypeError("fetch failed");
    return new Response(route.body ?? "", { status: route.status ?? 200 });
  });
  const sleeps: number[] = [];
  const options = { delayMs: 500, sleep: async (ms: number) => void sleeps.push(ms) };
  return { calls, sleeps, options };
}

async function collect(items: AsyncIterable<BatchItem>): Promise<BatchItem[]> {
  const all: BatchItem[] = [];
  for await (const item of items) all.push(item);
  return all;
}

const page = (title: string) => `<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;

describe("auditUrls (live batch, fetch stubbed)", () => {
  it("audits pages one at a time with the delay between them, fetching site resources once per origin", async () => {
    const { calls, sleeps, options } = stubSite({
      "https://a.example/p1": { body: page("One") },
      "https://a.example/p2": { body: page("Two") },
      "https://b.example/p3": { body: page("Three") },
      "https://a.example/robots.txt": { body: loadFixture("robots/allow-all.txt") },
      "https://b.example/robots.txt": { body: loadFixture("robots/block-all-ai.txt") },
    });
    const urls = parseUrlList("https://a.example/p1\nhttps://a.example/p2\nhttps://b.example/p3", {
      ...LIST,
      allowCrossOrigin: true,
    });
    const items = await collect(auditUrls(urls, options));

    expect(items.map((item) => ("result" in item ? item.result.finalUrl : item.error.kind))).toEqual([
      "https://a.example/p1",
      "https://a.example/p2",
      "https://b.example/p3",
    ]);
    expect(calls.filter((url) => url.endsWith("/robots.txt"))).toEqual([
      "https://a.example/robots.txt",
      "https://b.example/robots.txt",
    ]);
    expect(calls.filter((url) => url.endsWith("/llms.txt"))).toHaveLength(2);
    // Every request after the first page is preceded by a 500 ms pause.
    expect(sleeps).toEqual(Array(calls.length - 1).fill(500));
    const robotsB = items[2] && "result" in items[2] ? items[2].result.aiAccess.robotsStatus : null;
    expect(robotsB).toBe("ok");
  });

  it("stops requesting an origin after it answers 429, skipping its remaining URLs", async () => {
    const { calls, options } = stubSite({
      "https://a.example/p1": { status: 429 },
      "https://a.example/p2": { body: page("Two") },
      "https://a.example/p3": { body: page("Three") },
    });
    const urls = parseUrlList("https://a.example/p1\nhttps://a.example/p2\nhttps://a.example/p3", LIST);
    const items = await collect(auditUrls(urls, options));

    expect(items.map((item) => ("error" in item ? item.error.kind : "audited"))).toEqual([
      "http-status",
      "skipped",
      "skipped",
    ]);
    expect(calls.filter((url) => url.includes("/p"))).toEqual(["https://a.example/p1"]);
  });

  it("records a 403 as an error with the edge-block advisory, read once per origin, and keeps going", async () => {
    const { calls, options } = stubSite({
      "https://a.example/p1": { status: 403 },
      "https://a.example/p2": { status: 403 },
      "https://a.example/p3": { body: page("Three") },
      "https://a.example/robots.txt": { body: loadFixture("robots/allow-all.txt") },
    });
    const urls = parseUrlList("https://a.example/p1\nhttps://a.example/p2\nhttps://a.example/p3", LIST);
    let output = "";
    const summary = await runBatch(auditUrls(urls, options), {
      format: "text",
      details: false,
      failUnder: null,
      write: (chunk) => void (output += chunk),
    });

    expect(summary).toMatchObject({ pages: 3, audited: 1, errors: 2, blocked: 2 });
    expect(summary.advisories).toHaveLength(1);
    expect(summary.advisories[0]).toMatch(/^robots\.txt permits AI agents, but edge\/bot protection may block them/);
    expect(batchExitCode(summary)).toBe(2);
    expect(output).toContain("Advisories (do not affect any score):");
    // robots.txt: once for the advisory, once with the site resources for p3.
    expect(calls.filter((url) => url.endsWith("/robots.txt"))).toHaveLength(2);
  });
});
