import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const { version } = JSON.parse(read("package.json")) as { version: string };

describe("release version (package.json is the source)", () => {
  it("is what the CLI prints", { timeout: 30_000 }, () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", join(root, "src/cli.ts"), "--version"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(version);
  });

  it("is the version in package-lock.json", () => {
    const lock = JSON.parse(read("package-lock.json"));
    expect(lock.version).toBe(version);
    expect(lock.packages[""].version).toBe(version);
  });

  it("is the newest CHANGELOG entry, dated or marked unreleased", () => {
    const newest = read("CHANGELOG.md").match(/^## .*$/m)?.[0];
    expect(newest).toMatch(/^## \[[^\]]+\] — (\d{4}-\d{2}-\d{2}|unreleased)$/);
    expect(newest).toContain(`[${version}]`);
  });

  it("is the major.minor in the default User-Agent", () => {
    const userAgent = read("src/fetch/fetchPage.ts").match(/semantic-integrity\/(\S+) \(\+https/)?.[1];
    expect(userAgent).toBe(version.split(".").slice(0, 2).join("."));
  });
});
