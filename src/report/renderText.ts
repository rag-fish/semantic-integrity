import type { AiAccessReport, AuditResult, Finding, Severity } from "../types.js";
import { terminalSafeStrings } from "./terminalSafe.js";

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
/** Printed lines per section; the JSON output always carries every finding. */
const MAX_PRINTED_FINDINGS = 10;
/** Example values shown on a collapsed line, each at most MAX_EXAMPLE characters. */
const MAX_EXAMPLES = 3;
const MAX_EXAMPLE = 24;
const SEVERITY_RANK: Record<Severity, number> = { critical: 0, fail: 1, warn: 2, info: 3, pass: 4 };

/** Findings sharing an id and a layer, printed as one line. */
interface FindingGroup {
  first: Finding;
  examples: string[];
  count: number;
}

/** Render an AuditResult as a human-readable CLI report. */
export function renderText(audited: AuditResult): string {
  const result = terminalSafeStrings(audited);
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
    lines.push(...printedFindings(result.findings.filter((f) => f.category === category.category)));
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
  lines.push(...printedFindings(report.findings));
  for (const agent of report.agents) {
    const verdict = agent.pageAllowed ? "allowed" : "blocked";
    lines.push(`    ${agent.pageAllowed ? "○" : "●"} ${agent.token.padEnd(20)} ${verdict.padEnd(8)} ${agent.operator}, ${agent.purpose}`);
  }
  lines.push("");
  return lines;
}

function findingSection(title: string, findings: Finding[]): string[] {
  if (findings.length === 0) return [];
  return [title, ...printedFindings(findings), ""];
}

function advisorySection(advisories: string[]): string[] {
  if (advisories.length === 0) return [];
  return ["Advisories (do not affect score)", ...advisories.map((a) => `  ⚑ ${a}`), ""];
}

/**
 * One section's findings as indented lines: repeats of the same id in the
 * same layer collapse into one line, and at most MAX_PRINTED_FINDINGS lines
 * are kept, most severe first (then in analyzer order).
 */
function printedFindings(findings: Finding[]): string[] {
  const groups = groupFindings(findings);
  const kept = new Set(
    [...groups].sort((a, b) => SEVERITY_RANK[a.first.severity] - SEVERITY_RANK[b.first.severity]).slice(0, MAX_PRINTED_FINDINGS),
  );
  const lines = groups.filter((group) => kept.has(group)).map((group) => `  ${formatGroup(group)}`);
  const hidden = groups.filter((group) => !kept.has(group)).reduce((sum, group) => sum + group.count, 0);
  if (hidden > 0) lines.push(`  … ${hidden} more finding(s) not shown; --json lists all of them`);
  return lines;
}

/** Group by id + layer in first-seen order. Findings without a layer stay single. */
function groupFindings(findings: Finding[]): FindingGroup[] {
  const groups: FindingGroup[] = [];
  const byKey = new Map<string, FindingGroup>();
  for (const finding of findings) {
    const key = finding.layer === undefined ? undefined : `${finding.id}\u0000${finding.layer}`;
    const existing = key === undefined ? undefined : byKey.get(key);
    if (existing) {
      existing.count += 1;
      existing.examples.push(exampleOf(finding));
      continue;
    }
    const group: FindingGroup = { first: finding, examples: [exampleOf(finding)], count: 1 };
    groups.push(group);
    if (key !== undefined) byKey.set(key, group);
  }
  return groups;
}

/** The part of the detail after "<layer>: ", i.e. the value that differs between repeats. */
function exampleOf(finding: Finding): string {
  const detail = finding.detail ?? "";
  const prefix = `${finding.layer}: `;
  return finding.layer !== undefined && detail.startsWith(prefix) ? detail.slice(prefix.length) : detail;
}

function formatGroup(group: FindingGroup): string {
  if (group.count === 1) return formatFinding(group.first);
  const examples = [...new Set(group.examples)];
  const more = examples.length > MAX_EXAMPLES ? ` (+${examples.length - MAX_EXAMPLES} more)` : "";
  const shown = examples.slice(0, MAX_EXAMPLES).map((example) => truncate(example, MAX_EXAMPLE));
  const detail = `${group.first.layer}: ${shown.join(", ")}${more}`;
  return `${head(group.first)} ×${group.count} — ${truncate(detail, MAX_DETAIL)}`;
}

function formatFinding(finding: Finding): string {
  return finding.detail ? `${head(finding)} — ${truncate(finding.detail, MAX_DETAIL)}` : head(finding);
}

/** Every heuristic verdict says so, unless its message already does. */
function head(finding: Finding): string {
  const label = finding.heuristic && !/heuristic/i.test(finding.message) ? " (heuristic)" : "";
  return `${SYMBOL[finding.severity]} ${finding.message}${label}`;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
