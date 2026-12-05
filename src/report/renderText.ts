import type { AiAccessReport, AuditResult, Finding, Severity } from "../types.js";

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

const MAX_DETAIL = 100;

/** Render an AuditResult as a human-readable CLI report. */
export function renderText(result: AuditResult): string {
  const lines: string[] = [
    ...verdictBanner(result),
    scoreLine(result),
    `URL: ${result.finalUrl}`,
    `Page type: ${result.pageType.type} (heuristic: ${result.pageType.signals.join("; ")})`,
    "",
    ...scoredSections(result),
    ...aiAccessSection(result.aiAccess),
    ...findingSection("Standards advisories (do not affect score)", result.standards),
    ...advisorySection(result.advisories),
  ];
  return lines.join("\n").trimEnd();
}

/** The integrity gate overrides everything else, so it is the first thing a reader sees. */
function verdictBanner(result: AuditResult): string[] {
  const gate = result.score.gate;
  if (result.verdict !== "FAIL" || gate === null) return [];
  return [
    `‼ INTEGRITY FAIL — manipulation patterns found in machine-only layers; score capped at ${gate.cap}`,
    `  Triggered by: ${gate.findingIds.join(", ")}`,
    "",
  ];
}

function scoreLine(result: AuditResult): string {
  const { total, uncappedTotal } = result.score;
  const capped = uncappedTotal !== total ? ` (capped from ${uncappedTotal})` : "";
  return `LLM Readiness Score: ${total}/100${capped}`;
}

function scoredSections(result: AuditResult): string[] {
  const lines: string[] = [];
  for (const category of result.score.byCategory) {
    const label = CATEGORY_LABEL[category.category] ?? category.category;
    const points = category.possible === 0 ? "n/a" : `${category.earned}/${category.possible}`;
    lines.push(`${label} (${points})`);
    const findings = result.findings.filter((f) => f.category === category.category);
    lines.push(...findings.map((finding) => `  ${formatFinding(finding)}`));
    if (category.category === "parity" && result.parity.layers.length > 0) {
      const layers = result.parity.layers.map((l) => `${l.kind} ${l.where} (${l.words}w)`);
      lines.push(`  Layers compared: ${truncate(layers.join(", "), MAX_DETAIL)}`);
    }
    lines.push("");
  }
  return lines;
}

function aiAccessSection(report: AiAccessReport): string[] {
  if (report.robotsStatus === "not-checked") return [];
  const lines = [`AI access policy (robots.txt: ${report.robotsStatus}; does not affect score)`];
  lines.push(...report.findings.map((finding) => `  ${formatFinding(finding)}`));
  for (const agent of report.agents) {
    const verdict = agent.pageAllowed ? "allowed" : "blocked";
    lines.push(`    ${agent.pageAllowed ? "○" : "●"} ${agent.token.padEnd(20)} ${verdict.padEnd(8)} ${agent.operator}, ${agent.purpose}`);
  }
  lines.push("");
  return lines;
}

function findingSection(title: string, findings: Finding[]): string[] {
  if (findings.length === 0) return [];
  return [title, ...findings.map((finding) => `  ${formatFinding(finding)}`), ""];
}

function advisorySection(advisories: string[]): string[] {
  if (advisories.length === 0) return [];
  return ["Advisories (do not affect score)", ...advisories.map((a) => `  ⚑ ${a}`), ""];
}

/** Every heuristic verdict says so, unless its message already does. */
function formatFinding(finding: Finding): string {
  const label = finding.heuristic && !/heuristic/i.test(finding.message) ? " (heuristic)" : "";
  const head = `${SYMBOL[finding.severity]} ${finding.message}${label}`;
  return finding.detail ? `${head} — ${truncate(finding.detail, MAX_DETAIL)}` : head;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
