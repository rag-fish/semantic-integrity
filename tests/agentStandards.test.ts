import { describe, expect, it } from "vitest";
import { analyzeAgentStandards } from "../src/analyze/analyzeAgentStandards.js";
import { parsePage } from "../src/parse/parsePage.js";
import { loadFixture } from "./helpers.js";

const UCP_URL = "https://example.com/.well-known/ucp";
const plain = () => parsePage(loadFixture("good-page.html"));
const ucp = (body: string, statusCode = 200) => analyzeAgentStandards(plain(), { url: UCP_URL, statusCode, body });

describe("UCP profile detection (detection only)", () => {
  it("reports a complete profile with its version", () => {
    const [finding] = ucp(loadFixture("ucp/profile-valid.json"));
    expect(finding).toMatchObject({ id: "standards.ucp.detected", severity: "info" });
    expect(finding?.message).toContain("2026-08-25");
  });

  it("names the missing required members", () => {
    const [finding] = ucp(loadFixture("ucp/profile-incomplete.json"));
    expect(finding).toMatchObject({ id: "standards.ucp.incomplete", detail: "ucp.payment_handlers" });
  });

  it("does not mistake an HTML catch-all page for a profile", () => {
    expect(ucp("<!doctype html><p>Not found</p>").map((f) => f.id)).toEqual(["standards.ucp.unrecognized"]);
  });

  it("says nothing when there is no profile", () => {
    expect(ucp("", 404)).toEqual([]);
    expect(analyzeAgentStandards(plain(), undefined)).toEqual([]);
    expect(analyzeAgentStandards(plain(), { url: UCP_URL })).toEqual([]);
  });
});

describe("WebMCP signal detection (detection only)", () => {
  it("detects declarative forms, tools iframes and inline registration", () => {
    const parsed = parsePage(loadFixture("agent-tools-page.html"));
    expect(parsed.webMcp).toEqual({
      declarativeToolForms: ["find-store"],
      toolsIframes: 1,
      imperativeRegistrationText: true,
    });
    const findings = analyzeAgentStandards(parsed, undefined);
    expect(findings.map((f) => f.id)).toEqual([
      "standards.webmcp.declarative",
      "standards.webmcp.iframe",
      "standards.webmcp.imperative",
    ]);
    expect(findings.every((f) => f.severity === "info")).toBe(true);
    expect(findings.find((f) => f.id === "standards.webmcp.imperative")?.heuristic).toBe(true);
  });

  it("finds nothing on a page without WebMCP", () => {
    expect(analyzeAgentStandards(plain(), undefined)).toEqual([]);
  });
});
