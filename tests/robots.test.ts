import { describe, expect, it } from "vitest";
import { isAllowed, parseRobotsTxt, rulesFor } from "../src/parse/parseRobotsTxt.js";
import { analyzeAiAccess } from "../src/analyze/analyzeAiAccess.js";
import { loadFixture } from "./helpers.js";

const PAGE = "https://example.com/products/taurillon-tote";

function allowed(robotsText: string, token: string, path: string): boolean {
  return isAllowed(rulesFor(parseRobotsTxt(robotsText), token).rules, path);
}

function access(fixture: string, llmsTxtPresent = false) {
  return analyzeAiAccess({
    robotsTxt: { url: "https://example.com/robots.txt", statusCode: 200, body: loadFixture(`robots/${fixture}`) },
    pageUrl: PAGE,
    llmsTxtPresent,
  });
}

describe("parseRobotsTxt (RFC 9309)", () => {
  it("groups consecutive user-agent lines and matches tokens case-insensitively", () => {
    const robots = parseRobotsTxt(loadFixture("robots/block-training.txt"));
    expect(robots.groups[0]?.userAgents).toEqual(["gptbot", "claudebot", "ccbot", "meta-externalagent"]);
    expect(rulesFor(robots, "GPTBOT").matchedGroup).toBe("gptbot");
  });

  it("falls back to the * group, then to no rules", () => {
    expect(rulesFor(parseRobotsTxt("User-agent: *\nDisallow: /x"), "GPTBot").matchedGroup).toBe("*");
    expect(rulesFor(parseRobotsTxt("User-agent: other\nDisallow: /"), "GPTBot").matchedGroup).toBe("none");
  });

  it("merges groups that name the same token", () => {
    const text = "User-agent: a\nDisallow: /x\n\nUser-agent: b\nDisallow: /\n\nUser-agent: a\nDisallow: /y";
    expect(rulesFor(parseRobotsTxt(text), "a").rules.map((r) => r.pattern)).toEqual(["/x", "/y"]);
  });

  it("uses the longest match and lets allow win a tie", () => {
    const text = "User-agent: *\nDisallow: /shop\nAllow: /shop/public\nDisallow: /tie\nAllow: /tie";
    expect(allowed(text, "x", "/shop/private")).toBe(false);
    expect(allowed(text, "x", "/shop/public/item")).toBe(true);
    expect(allowed(text, "x", "/tie")).toBe(true);
  });

  it("supports * and $ wildcards", () => {
    const text = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp*/cache";
    expect(allowed(text, "x", "/files/a.pdf")).toBe(false);
    expect(allowed(text, "x", "/files/a.pdf?x=1")).toBe(true);
    expect(allowed(text, "x", "/tmp123/cache/a")).toBe(false);
  });

  it("treats an empty Disallow as no rule and always allows /robots.txt", () => {
    expect(allowed("User-agent: *\nDisallow:", "x", "/anything")).toBe(true);
    expect(allowed("User-agent: *\nDisallow: /", "x", "/robots.txt")).toBe(true);
  });

  it("ignores rules before the first user-agent line", () => {
    expect(allowed("Disallow: /\nUser-agent: *\nAllow: /a", "x", "/b")).toBe(true);
  });
});

describe("analyzeAiAccess", () => {
  const byToken = (report: ReturnType<typeof access>) =>
    Object.fromEntries(report.agents.map((a) => [a.token, a.pageAllowed]));

  it("allows every agent under an allow-all policy and flags nothing", () => {
    const report = access("allow-all.txt", true);
    expect(report.robotsStatus).toBe("ok");
    expect(report.agents.every((a) => a.pageAllowed)).toBe(true);
    expect(report.findings.every((f) => f.severity === "info")).toBe(true);
  });

  it("separates training from search and user-triggered agents", () => {
    const access_ = byToken(access("block-training.txt"));
    expect(access_["GPTBot"]).toBe(false);
    expect(access_["Google-Extended"]).toBe(false);
    expect(access_["OAI-SearchBot"]).toBe(true);
    expect(access_["Claude-User"]).toBe(true);
  });

  it("never flags blocking as a defect on its own", () => {
    const report = access("block-all-ai.txt", false);
    expect(report.findings.some((f) => f.severity === "warn" || f.severity === "fail")).toBe(false);
  });

  it("flags llms.txt published while every AI crawler is blocked", () => {
    const report = access("block-all-ai.txt", true);
    expect(report.findings.map((f) => f.id)).toContain("ai-access.contradiction.llmstxt");
  });

  it("notes blocked agents whose operators say robots.txt may not apply", () => {
    const note = access("block-all-ai.txt").findings.find((f) => f.id === "ai-access.may-ignore");
    expect(note?.detail).toBe("ChatGPT-User, Perplexity-User, meta-externalfetcher");
  });

  it("applies Apple's documented Googlebot fallback for Applebot", () => {
    const applebot = access("googlebot-only.txt").agents.find((a) => a.token === "Applebot");
    expect(applebot?.matchedGroup).toBe("googlebot (fallback)");
    expect(applebot?.pageAllowed).toBe(true);
    // Other agents fall through to "*", which disallows everything.
    expect(access("googlebot-only.txt").agents.find((a) => a.token === "GPTBot")?.pageAllowed).toBe(false);
  });

  it("follows RFC 9309 for 4xx (allow all) and 5xx/unreachable (disallow all)", () => {
    const notFound = analyzeAiAccess({
      robotsTxt: { url: "u", statusCode: 404 },
      pageUrl: PAGE,
      llmsTxtPresent: false,
    });
    expect(notFound.robotsStatus).toBe("not-found");
    expect(notFound.agents.every((a) => a.pageAllowed)).toBe(true);

    const unreachable = analyzeAiAccess({ robotsTxt: { url: "u" }, pageUrl: PAGE, llmsTxtPresent: false });
    expect(unreachable.robotsStatus).toBe("unreachable");
    expect(unreachable.agents.every((a) => !a.pageAllowed)).toBe(true);
    expect(unreachable.findings.map((f) => f.id)).toContain("ai-access.robots.unreachable");
  });

  it("reports not-checked when robots.txt was never fetched", () => {
    const report = analyzeAiAccess({ robotsTxt: undefined, pageUrl: PAGE, llmsTxtPresent: true });
    expect(report).toEqual({ robotsStatus: "not-checked", agents: [], findings: [] });
  });
});
