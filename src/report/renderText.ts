import type { AuditResult, Finding, Severity } from "../types.js";

const SYMBOL: Record<Severity, string> = {
  pass: "✓",
  warn: "⚠",
  fail: "✗",
  info: "•",
  critical: "‼",
};

const CATEGORY_LABEL: Record<string, string> = {
  metadata: "Metadata",
  "structured-data": "Structured Data",
  content: "Content",
  integrity: "Integrity",
  parity: "Representation Parity",
};

/** Render an AuditResult as a human-readable CLI report. */
export function renderText(result: AuditResult): string {
  const lines: string[] = [];
  lines.push(`LLM Readiness Score: ${result.score.total}/100`);
  lines.push(`URL: ${result.finalUrl}`);
  lines.push("");

  for (const category of result.score.byCategory) {
    const label = CATEGORY_LABEL[category.category] ?? category.category;
    lines.push(`${label} (${category.earned}/${category.possible})`);
    const findings = result.findings.filter((f) => f.category === category.category);
    for (const finding of findings) {
      lines.push(`  ${formatFinding(finding)}`);
    }
    lines.push("");
  }

  if (result.advisories.length > 0) {
    lines.push("Advisories (do not affect score)");
    for (const advisory of result.advisories) {
      lines.push(`  ⚑ ${advisory}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function formatFinding(finding: Finding): string {
  const head = `${SYMBOL[finding.severity]} ${finding.message}`;
  return finding.detail ? `${head} — ${truncate(finding.detail, 80)}` : head;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
