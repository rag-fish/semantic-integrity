import { describe, expect, it } from "vitest";
import { auditSnapshot, SCHEMA_VERSION } from "../src/index.js";
import { renderJson } from "../src/report/renderJson.js";
import { renderText } from "../src/report/renderText.js";
import { loadFixture, snapshotFrom } from "./helpers.js";

const withSiteFiles = () =>
  snapshotFrom("parity/hidden-llm-text.html", {
    llmsTxt: { present: true, url: "https://example.com/llms.txt", statusCode: 200, body: loadFixture("llms/invalid.txt") },
    robotsTxt: { url: "https://example.com/robots.txt", statusCode: 200, body: loadFixture("robots/block-training.txt") },
  });

describe("renderJson", () => {
  it("versions the output and includes every section", () => {
    const json = JSON.parse(renderJson(auditSnapshot(withSiteFiles())));
    expect(json.schemaVersion).toBe(SCHEMA_VERSION);
    expect(Object.keys(json)).toEqual([
      "schemaVersion",
      "verdict",
      "url",
      "finalUrl",
      "fetchedAt",
      "pageType",
      "score",
      "findings",
      "advisories",
      "parity",
      "aiAccess",
      "standards",
    ]);
    expect(json.parity.layers.map((l: { kind: string }) => l.kind)).toEqual([
      "offscreen",
      "custom-tag",
      "comment",
      "data-attribute",
    ]);
    expect(json.aiAccess.agents).toHaveLength(15);
  });
});

describe("renderText", () => {
  const text = renderText(auditSnapshot(withSiteFiles()));

  it("shows page type, parity, AI access and standards sections", () => {
    expect(text).toMatch(/^Page type: product \(heuristic: /m);
    expect(text).toMatch(/^Representation Parity \(\d+\/20\)$/m);
    expect(text).toMatch(/^AI access policy \(robots.txt: ok; does not affect score\)$/m);
    expect(text).toMatch(/^Standards advisories \(do not affect score\)$/m);
    expect(text).toContain("Layers compared: offscreen div");
  });

  it("labels heuristic findings", () => {
    expect(text).toMatch(/Unsupported machine-only claim: quantity not shown on the visible page \(heuristic\)/);
  });

  it("omits sections that have nothing to say", () => {
    const plain = renderText(auditSnapshot(snapshotFrom("good-page.html")));
    expect(plain).not.toContain("AI access policy");
    expect(plain).not.toContain("Standards advisories");
  });
});
