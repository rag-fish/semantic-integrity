import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { PageSnapshot } from "../src/types.js";

const here = dirname(fileURLToPath(import.meta.url));

export function loadFixture(name: string): string {
  return readFileSync(join(here, "fixtures", name), "utf8");
}

/** Build a PageSnapshot from fixture HTML without touching the network. */
export function snapshotFrom(
  name: string,
  overrides: Partial<PageSnapshot> = {},
): PageSnapshot {
  return snapshotOf(loadFixture(name), overrides);
}

/** Build a PageSnapshot from an HTML string without touching the network. */
export function snapshotOf(html: string, overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  const url = "https://example.com/test";
  return {
    requestedUrl: url,
    finalUrl: url,
    statusCode: 200,
    html,
    fetchedAt: "2026-01-01T00:00:00.000Z",
    llmsTxt: { present: false, url: "https://example.com/llms.txt" },
    ...overrides,
  };
}
