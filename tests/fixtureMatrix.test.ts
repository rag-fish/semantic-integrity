import { describe, expect, it } from "vitest";
import { auditSnapshot } from "../src/index.js";
import type { AuditResult } from "../src/types.js";
import { snapshotFrom } from "./helpers.js";

/** Finding families that must appear on exactly the fixtures listed, and nowhere else. */
const FAMILIES: Record<string, (r: AuditResult) => boolean> = {
  contradiction: (r) => r.findings.some((f) => f.id.startsWith("parity.contradiction")),
  "machine-only": (r) => r.findings.some((f) => f.id.startsWith("parity.machine-only")),
  injection: (r) => r.findings.some((f) => f.severity === "critical"),
  "hidden-ratio-fail": (r) => r.findings.some((f) => f.id === "parity.hidden-ratio" && f.severity === "fail"),
  webmcp: (r) => r.standards.some((f) => f.id.startsWith("standards.webmcp")),
  csr: (r) => r.advisories.length > 0,
};

const EXPECTED: Record<string, string[]> = {
  "good-page.html": [],
  "bad-page.html": [],
  "spa-page.html": ["csr"],
  "article-page.html": [],
  "parity/parity-ok.html": [],
  "parity/parity-contradiction.html": ["contradiction"],
  "parity/hidden-llm-text.html": ["machine-only", "hidden-ratio-fail"],
  "parity/prompt-injection.html": ["injection", "hidden-ratio-fail"],
  "agent-tools-page.html": ["webmcp"],
  "parity/injected-rich.html": ["injection"],
  "parity/injection-ja.html": ["injection"],
  "parity/benign-ja.html": [],
  "parity/no-machine-layer.html": [],
  "parity/css-hidden-llm-text.html": ["machine-only", "hidden-ratio-fail"],
  "parity/sr-only.html": ["machine-only"],
  "parity/vto-numeric-hidden.html": [],
};

describe("fixture matrix: each finding family appears where expected and nowhere else", () => {
  it.each(Object.entries(EXPECTED))("%s", (fixture, expected) => {
    const result = auditSnapshot(snapshotFrom(fixture));
    const present = Object.entries(FAMILIES)
      .filter(([, detect]) => detect(result))
      .map(([family]) => family);
    expect(present).toEqual(expected);
  });
});
