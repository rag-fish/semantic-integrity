import { describe, expect, it } from "vitest";
import { auditSnapshot, SCHEMA_VERSION } from "../src/index.js";
import { renderJson } from "../src/report/renderJson.js";
import { renderText } from "../src/report/renderText.js";
import type { Finding } from "../src/types.js";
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

describe("renderText finding aggregation", () => {
  const LAYER = "css-hidden div.specs [css .specs, heuristic]";
  const machineOnly = (raw: string, layer = LAYER): Finding => ({
    id: "parity.machine-only.quantity",
    category: "parity",
    severity: "warn",
    message: "Unsupported machine-only claim: quantity not shown on the visible page",
    detail: `${layer}: ${raw}`,
    heuristic: true,
    layer,
  });
  const withParity = (extra: Finding[]) => {
    const result = auditSnapshot(snapshotFrom("good-page.html"));
    return { ...result, findings: [...result.findings, ...extra] };
  };
  const parityLines = (text: string) => {
    const section = text.split("\n\n").find((block) => block.startsWith("Representation Parity")) ?? "";
    return section.split("\n").slice(1);
  };

  it("collapses repeats of one id in one layer into a line with a count and 3 examples", () => {
    const repeats = ["12cm", "40kg", "7mm", "3l", "9cm"].map((raw) => machineOnly(raw));
    const lines = parityLines(renderText(withParity(repeats)));
    const collapsed = lines.filter((line) => line.includes("machine-only claim"));
    expect(collapsed).toEqual([
      `  ⚠ Unsupported machine-only claim: quantity not shown on the visible page (heuristic) ×5 — ${LAYER}: 12cm, 40kg, 7mm (+2 more)`,
    ]);
  });

  it("keeps findings from different layers on separate lines", () => {
    const lines = parityLines(renderText(withParity([machineOnly("1cm", "hidden div#a"), machineOnly("2cm", "hidden div#b")])));
    expect(lines.filter((line) => line.includes("machine-only claim"))).toHaveLength(2);
  });

  it("prints at most 10 lines per section, most severe first, and points to --json", () => {
    const many = Array.from({ length: 14 }, (_, i) => machineOnly(`${i}cm`, `hidden div#n${i}`));
    const result = withParity(many);
    const lines = parityLines(renderText(result));
    const findingLines = lines.filter((line) => !line.startsWith("  Layers compared"));
    expect(findingLines).toHaveLength(11);
    expect(findingLines.at(-1)).toMatch(/^ {2}… \d+ more finding\(s\) not shown; --json lists all of them$/);
    expect(findingLines.slice(0, 10).every((line) => line.includes("⚠"))).toBe(true);
    expect(JSON.parse(renderJson(result)).findings.filter((f: Finding) => f.id === "parity.machine-only.quantity")).toHaveLength(14);
  });
});
