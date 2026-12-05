import { afterEach, describe, expect, it, vi } from "vitest";
import { audit, FetchError } from "../src/index.js";
import { EDGE_BLOCK_ADVISORY } from "../src/analyze/analyzeAiAccess.js";
import { loadFixture } from "./helpers.js";

const PAGE = "https://shop.example.com/p";
const ROBOTS = "https://shop.example.com/robots.txt";

afterEach(() => vi.unstubAllGlobals());

/** Page answers `pageStatus`; robots.txt answers from the table (absent → network error). */
function stubSite(pageStatus: number, robots?: { status: number; body?: string }) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = input.toString();
    calls.push(url);
    if (url === PAGE) return new Response("blocked", { status: pageStatus });
    if (url === ROBOTS && robots !== undefined) return new Response(robots.body ?? "", { status: robots.status });
    throw new TypeError("fetch failed");
  });
  return calls;
}

async function failure(): Promise<FetchError> {
  const error = await audit(PAGE, { delayMs: 0 }).catch((e: unknown) => e);
  if (!(error instanceof FetchError)) throw new Error("expected a FetchError");
  return error;
}

describe("edge-block advisory (non-scoring)", () => {
  it.each([403, 429])("is added when robots.txt invites AI agents but the page answered %i", async (status) => {
    stubSite(status, { status: 200, body: loadFixture("robots/allow-all.txt") });
    const error = await failure();
    expect(error.advisories).toHaveLength(1);
    expect(error.advisories[0]).toContain(EDGE_BLOCK_ADVISORY);
    expect(error.advisories[0]).toMatch(/robots\.txt allows this page to: GPTBot/);
  });

  it("counts a missing robots.txt (404) as permission, per RFC 9309", async () => {
    stubSite(403, { status: 404 });
    expect((await failure()).advisories).toHaveLength(1);
  });

  it("stays quiet when robots.txt blocks every AI agent (a consistent choice)", async () => {
    stubSite(403, { status: 200, body: loadFixture("robots/block-all-ai.txt") });
    expect((await failure()).advisories).toEqual([]);
  });

  it("stays quiet when robots.txt is unreachable", async () => {
    stubSite(403);
    expect((await failure()).advisories).toEqual([]);
  });

  it.each([401, 404, 500])("does not read robots.txt after a %i", async (status) => {
    const calls = stubSite(status, { status: 200, body: loadFixture("robots/allow-all.txt") });
    expect((await failure()).advisories).toEqual([]);
    expect(calls).toEqual([PAGE]);
  });
});
