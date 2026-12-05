import { spawnSync } from "node:child_process";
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
    expect(result.score.total).toBe(98);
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
