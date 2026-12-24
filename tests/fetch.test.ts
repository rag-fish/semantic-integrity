import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stylesheetUrls } from "../src/parse/stylesheetLinks.js";
import { fetchPage } from "../src/fetch/fetchPage.js";
import { checkLinks, MAX_LINK_CHECKS } from "../src/fetch/checkLinks.js";
import { loadFixture } from "./helpers.js";

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;

/** Replace global fetch with a URL → response table. Unknown URLs fail like a network error. */
function stubFetch(routes: Record<string, Route>) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = input.toString();
    calls.push({ url, method: init?.method ?? "GET" });
    const route = routes[url];
    if (route === undefined) throw new TypeError("fetch failed");
    return route(init);
  });
  return calls;
}

const text = (body: string, status = 200) => () => new Response(body, { status });

/** No pauses between auxiliary requests: politeness has its own tests. */
const FAST = { delayMs: 0 };

afterEach(() => vi.unstubAllGlobals());

describe("fetchPage (network stubbed at the fetch boundary)", () => {
  it("collects page, llms.txt, llms-full.txt, robots.txt and link checks", async () => {
    const calls = stubFetch({
      "https://example.com/p": text(loadFixture("good-page.html")),
      "https://example.com/llms.txt": text(loadFixture("llms/valid.txt")),
      "https://example.com/llms-full.txt": text("", 404),
      "https://example.com/robots.txt": text(loadFixture("robots/allow-all.txt")),
      "https://example.com/products/taurillon-tote.md": text("", 200),
      "https://example.com/docs/care.md": text("", 404),
      "https://example.com/about.md": text("", 200),
      "https://example.com/.well-known/ucp": text(loadFixture("ucp/profile-valid.json")),
    });

    const snapshot = await fetchPage(new URL("https://example.com/p"), FAST);

    expect(snapshot.llmsTxt.present).toBe(true);
    expect(snapshot.llmsTxt.body).toContain("# Maison Example");
    expect(snapshot.llmsFullTxt?.statusCode).toBe(404);
    expect(snapshot.robotsTxt?.body).toContain("User-agent: *");
    expect(snapshot.llmsLinkChecks?.filter((c) => !c.ok).map((c) => c.url)).toEqual([
      "https://example.com/docs/care.md",
    ]);
    expect(snapshot.ucpProfile?.body).toContain('"version": "2026-08-25"');
    expect(calls.some((c) => c.method === "HEAD")).toBe(true);
  });

  it("degrades every auxiliary probe to 'absent' instead of failing the audit", async () => {
    stubFetch({ "https://example.com/p": text("<html><body>x</body></html>") });
    const snapshot = await fetchPage(new URL("https://example.com/p"), FAST);
    expect(snapshot.llmsTxt.present).toBe(false);
    expect(snapshot.robotsTxt?.statusCode).toBeUndefined();
    expect(snapshot.llmsLinkChecks).toEqual([]);
  });

  it("turns a page timeout into a readable error", async () => {
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
    );
    await expect(fetchPage(new URL("https://example.com/slow"), { ...FAST, timeoutMs: 10 })).rejects.toThrow(
      /timed out after 10ms/,
    );
  });

  it("times out auxiliary probes without throwing", async () => {
    const hang: Route = (init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    stubFetch({
      "https://example.com/p": text("<html><body>x</body></html>"),
      "https://example.com/robots.txt": hang,
    });
    const snapshot = await fetchPage(new URL("https://example.com/p"), { ...FAST, timeoutMs: 20 });
    expect(snapshot.robotsTxt).toEqual({ url: "https://example.com/robots.txt" });
  });
});

describe("stylesheet fetching (CSS-hidden detection)", () => {
  const page = '<html><head><link rel="stylesheet" href="/s.css"><link rel="stylesheet" href="https://cdn.example.net/x.css"></head><body></body></html>';

  it("fetches same-origin stylesheets only", async () => {
    const calls = stubFetch({
      "https://example.com/p": text(page),
      "https://example.com/s.css": text(".llm{display:none}"),
    });
    const snapshot = await fetchPage(new URL("https://example.com/p"), FAST);
    const [sheet] = snapshot.stylesheets ?? [];
    expect(snapshot.stylesheets).toHaveLength(1);
    expect(sheet).toMatchObject({ url: "https://example.com/s.css", statusCode: 200, body: ".llm{display:none}", contentType: "text/plain;charset=UTF-8" });
    expect(sheet?.hashes?.sha256).toBe(createHash("sha256").update(".llm{display:none}").digest("base64"));
    expect(calls.some((c) => c.url.startsWith("https://cdn.example.net"))).toBe(false);
  });

  it("resolves stylesheets against <base>", () => {
    expect(stylesheetUrls('<base href="/shop/"><link rel="stylesheet" href="s.css">', "https://example.com/p")).toEqual(["https://example.com/shop/s.css"]);
    for (const base of ['<svg><base href="/n/"/></svg>', '<base href="data:text/plain,x">'])
      expect(stylesheetUrls(`${base}<link rel="stylesheet" href="s.css">`, "https://example.com/p")).toEqual(["https://example.com/s.css"]);
    expect(stylesheetUrls(`<base href="/shop/?${"a".repeat(20_000)}"><link rel="stylesheet" href="s.css">`, "https://example.com/p")).toEqual(["https://example.com/shop/s.css"]);
    expect(stylesheetUrls('<link rel="stylesheet" href="s.css#1"><link rel="stylesheet" href="s.css#2">', "https://example.com/p")).toEqual(["https://example.com/s.css"]);
    expect(stylesheetUrls('<base href="https://cdn.example.net/"><link rel="stylesheet" href="s.css">', "https://example.com/p")).toEqual([]);
  });

  it("decodes a stylesheet by its byte order mark or charset", async () => {
    const utf16 = Buffer.from("\ufeff.llm{display:none}", "utf16le");
    stubFetch({ "https://example.com/p": text(page), "https://example.com/s.css": () => new Response(utf16, { headers: { "content-type": "text/css" } }) });
    const snapshot = await fetchPage(new URL("https://example.com/p"), FAST);
    expect(snapshot.stylesheets?.[0]?.body).toBe(".llm{display:none}");
  });

  it("does not spend the limit on links that load nothing", () => {
    const link = (attributes: string) => `<link rel="stylesheet" ${attributes}>`;
    const decoys = [0, 1, 2, 3, 4].map((i) => (i % 2 ? link(`disabled href="${i}.css"`) : `<template>${link(`href="${i}.css"`)}</template>`)).join("") + '<style title="a"></style>' + link('title="b" href="set.css"');
    const urls = stylesheetUrls(`${decoys}${link('href="p.css" media="print and (min-width:1px)"')}${link('href="s.css"')}${link(`href="late.css" media="print" onload="this.media='all'"`)}${link('href="print.css" media="print" onload="log()"')}`, "https://example.com/p");
    expect(urls.map((url) => new URL(url).pathname)).toEqual(["/s.css", "/late.css", "/0.css", "/1.css", "/2.css"]);
  });

  it("gives stylesheets only what is left of the page's time budget", async () => {
    stubFetch({
      "https://example.com/p": text(page),
      "https://example.com/s.css": (init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    });
    const started = Date.now();
    const snapshot = await fetchPage(new URL("https://example.com/p"), { ...FAST, timeoutMs: 40 });
    expect(snapshot.stylesheets).toEqual([{ url: "https://example.com/s.css" }]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("User-Agent", () => {
  const userAgents = () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("user-agent") ?? "");
      if (input.toString() === "https://example.com/p") return new Response(PAGE_WITH_SHEET);
      throw new TypeError("fetch failed");
    });
    return seen;
  };
  const PAGE_WITH_SHEET = '<html><head><link rel="stylesheet" href="/s.css"></head><body>x</body></html>';

  it("identifies the tool and its repository by default, on every request", async () => {
    const seen = userAgents();
    await fetchPage(new URL("https://example.com/p"), FAST);
    expect(seen.length).toBeGreaterThan(4);
    expect(new Set(seen)).toEqual(new Set(["semantic-integrity/0.2 (+https://github.com/rag-fish/semantic-integrity)"]));
  });

  it("sends the operator's --user-agent unchanged on every request", async () => {
    const seen = userAgents();
    await fetchPage(new URL("https://example.com/p"), { ...FAST, userAgent: "acme-seo-audit/1.0 (ops@acme.example)" });
    expect(new Set(seen)).toEqual(new Set(["acme-seo-audit/1.0 (ops@acme.example)"]));
  });
});

describe("checkLinks", () => {
  it("caps the number of probes", async () => {
    const urls = Array.from({ length: MAX_LINK_CHECKS + 5 }, (_, i) => `https://example.com/${i}`);
    stubFetch(Object.fromEntries(urls.map((u) => [u, text("", 200)])));
    expect(await checkLinks(urls, { userAgent: "ua", timeoutMs: 100 })).toHaveLength(MAX_LINK_CHECKS);
  });

  it("never probes loopback, private or link-local hosts listed by the site", async () => {
    const calls = stubFetch({ "https://example.com/ok": text("", 200) });
    const results = await checkLinks(
      [
        "http://169.254.169.254/latest/meta-data/",
        "http://localhost:8080/admin",
        "http://10.0.0.5/",
        "http://192.168.1.1/",
        "http://172.20.0.1/",
        "http://[::1]/",
        "https://example.com/ok",
      ],
      { userAgent: "ua", timeoutMs: 100 },
    );
    expect(calls.map((c) => c.url)).toEqual(["https://example.com/ok"]);
    expect(results).toHaveLength(1);
  });

  it("retries with GET when a server rejects HEAD", async () => {
    stubFetch({
      "https://example.com/x": (init) => new Response("", { status: init?.method === "HEAD" ? 405 : 200 }),
    });
    const [result] = await checkLinks(["https://example.com/x"], { userAgent: "ua", timeoutMs: 100 });
    expect(result).toEqual({ url: "https://example.com/x", statusCode: 200, ok: true });
  });
});
