import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPage } from "../src/fetch/fetchPage.js";
import { FetchError } from "../src/fetch/fetchErrors.js";
import { MAX_RETRY_AFTER_MS, retryAfterMs } from "../src/fetch/polite.js";
import { loadFixture } from "./helpers.js";

const ORIGIN = "https://example.com";
const PAGE = new URL(`${ORIGIN}/p`);

afterEach(() => vi.unstubAllGlobals());

/** Records every sleep instead of waiting, so the tests are instant and exact. */
function recordingSleep() {
  const sleeps: number[] = [];
  return { sleeps, sleep: async (ms: number) => void sleeps.push(ms) };
}

type Responder = () => Response;

/**
 * Stub fetch with a URL → responder (or list of responders, one per call)
 * table. Records the call order and the most requests ever in flight at once.
 */
function stubFetch(routes: Record<string, Responder | Responder[]>) {
  const calls: string[] = [];
  let inFlight = 0;
  const stats = { calls, maxInFlight: 0 };
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = input.toString();
    calls.push(url);
    inFlight += 1;
    stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
    const route = routes[url];
    const responder = Array.isArray(route) ? route[calls.filter((c) => c === url).length - 1] : route;
    if (responder === undefined) throw new TypeError("fetch failed");
    return responder();
  });
  return stats;
}

const ok = (body = "") => () => new Response(body, { status: 200 });
const tooMany = (retryAfter?: string) => () =>
  new Response("slow down", { status: 429, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter } });

const PAGE_WITH_SHEET = '<html><head><link rel="stylesheet" href="/s.css"></head><body>x</body></html>';

describe("polite fetching", () => {
  it("runs auxiliary requests one at a time, pausing 250 ms before each by default", async () => {
    const stats = stubFetch({
      [`${ORIGIN}/p`]: ok(PAGE_WITH_SHEET),
      [`${ORIGIN}/s.css`]: ok("a{}"),
      [`${ORIGIN}/robots.txt`]: ok("User-agent: *\nAllow: /"),
      [`${ORIGIN}/llms.txt`]: ok(loadFixture("llms/valid.txt")),
      [`${ORIGIN}/products/taurillon-tote.md`]: ok(),
      [`${ORIGIN}/docs/care.md`]: ok(),
      [`${ORIGIN}/about.md`]: ok(),
    });
    const { sleeps, sleep } = recordingSleep();
    await fetchPage(PAGE, { sleep });

    expect(stats.maxInFlight).toBe(1);
    expect(stats.calls.slice(0, 6)).toEqual([
      `${ORIGIN}/p`,
      `${ORIGIN}/s.css`,
      `${ORIGIN}/robots.txt`,
      `${ORIGIN}/llms.txt`,
      `${ORIGIN}/llms-full.txt`,
      `${ORIGIN}/.well-known/ucp`,
    ]);
    // One pause per auxiliary request; none before the page itself.
    expect(sleeps).toEqual(Array(stats.calls.length - 1).fill(250));
  });

  it("uses the configured delay, and none at 0", async () => {
    stubFetch({ [`${ORIGIN}/p`]: ok("<html><body>x</body></html>") });
    const slow = recordingSleep();
    await fetchPage(PAGE, { sleep: slow.sleep, delayMs: 1000 });
    expect(new Set(slow.sleeps)).toEqual(new Set([1000]));

    const none = recordingSleep();
    await fetchPage(PAGE, { sleep: none.sleep, delayMs: 0 });
    expect(none.sleeps).toEqual([]);
  });

  it("honors a 429 Retry-After once and then succeeds", async () => {
    const stats = stubFetch({ [`${ORIGIN}/p`]: [tooMany("2"), ok("<html><body>after the wait</body></html>")] });
    const { sleeps, sleep } = recordingSleep();
    const snapshot = await fetchPage(PAGE, { sleep, delayMs: 0 });
    expect(sleeps).toEqual([2000]);
    expect(stats.calls.filter((c) => c === `${ORIGIN}/p`)).toHaveLength(2);
    expect(snapshot.html).toContain("after the wait");
  });

  it("retries only once", async () => {
    const stats = stubFetch({ [`${ORIGIN}/p`]: [tooMany("1"), tooMany("1"), ok()] });
    const { sleep } = recordingSleep();
    await expect(fetchPage(PAGE, { sleep, delayMs: 0 })).rejects.toMatchObject({ kind: "http-status", status: 429 });
    expect(stats.calls.filter((c) => c === `${ORIGIN}/p`)).toHaveLength(2);
  });

  it.each([
    ["no Retry-After", undefined],
    ["a Retry-After over 10 s", "30"],
  ])("does not retry with %s", async (_label, header) => {
    const stats = stubFetch({ [`${ORIGIN}/p`]: [tooMany(header), ok()] });
    const { sleeps, sleep } = recordingSleep();
    const error = await fetchPage(PAGE, { sleep, delayMs: 0 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FetchError);
    expect(sleeps).toEqual([]);
    expect(stats.calls).toEqual([`${ORIGIN}/p`]);
  });

  it("honors Retry-After on auxiliary requests too", async () => {
    stubFetch({
      [`${ORIGIN}/p`]: ok("<html><body>x</body></html>"),
      [`${ORIGIN}/robots.txt`]: [tooMany("3"), ok("User-agent: *\nDisallow: /private")],
    });
    const { sleeps, sleep } = recordingSleep();
    const snapshot = await fetchPage(PAGE, { sleep, delayMs: 0 });
    expect(sleeps).toEqual([3000]);
    expect(snapshot.robotsTxt?.statusCode).toBe(200);
  });
});

describe("retryAfterMs", () => {
  const now = Date.parse("2026-12-05T10:00:00Z");
  it.each<[string | null, number | null]>([
    ["5", 5000],
    [" 0 ", 0],
    ["Sat, 05 Dec 2026 10:00:07 GMT", 7000],
    ["Sat, 05 Dec 2026 09:59:00 GMT", 0],
    ["soon", null],
    ["-1", null],
    [null, null],
  ])("%s → %s", (header, expected) => {
    expect(retryAfterMs(header, now)).toBe(expected);
  });

  it("caps honored waits at 10 s", () => {
    expect(MAX_RETRY_AFTER_MS).toBe(10_000);
  });
});
