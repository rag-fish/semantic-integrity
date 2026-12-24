import { terminalSafeJson, terminalSafeStrings } from "../report/terminalSafe.js";
import { SCHEMA_VERSION } from "../types.js";
import type { BatchItem, BatchRow, BatchSummary } from "./tally.js";

const MAX_SOURCE = 48;
const MAX_TOP = 72;
const URL_SOURCE_WIDTH = "canonical".length;
/** Origins named in the text summary; the JSONL summary lists them all. */
const MAX_ORIGINS = 10;

/** One JSONL line per page: the AuditResult with `type`, `source` and `urlSource` in front, or an error record. */
export function pageLine(item: BatchItem): string {
  if ("result" in item) {
    return jsonLine({ type: "page", source: item.source, urlSource: item.urlSource, ...item.result });
  }
  return jsonLine({ type: "error", source: item.source, schemaVersion: SCHEMA_VERSION, error: item.error });
}

export function summaryLine(summary: BatchSummary): string {
  return jsonLine({ type: "summary", schemaVersion: SCHEMA_VERSION, ...summary });
}

function jsonLine(record: object): string {
  return terminalSafeJson(JSON.stringify(record));
}

/** Summary table plus aggregate statistics, for the text format. */
export function renderBatchSummary(tallied: BatchRow[], totals: BatchSummary): string {
  const rows = terminalSafeStrings(tallied);
  const summary = terminalSafeStrings(totals);
  const counts = `${summary.pass} PASS, ${summary.fail} FAIL, ${summary.errors} ERROR`;
  return [
    `Batch audit: ${summary.pages} page(s) — ${counts}`,
    "",
    ...table(rows),
    "",
    ...statistics(summary),
  ].join("\n");
}

function table(rows: BatchRow[]): string[] {
  const sourceWidth = Math.min(MAX_SOURCE, Math.max(4, ...rows.map((row) => row.source.length)));
  const header = `${"Page".padEnd(sourceWidth)}  ${"Type".padEnd(8)}  Score  Verdict  ${"URL from".padEnd(URL_SOURCE_WIDTH)}  Top findings`;
  const lines = rows.map((row) =>
      [
        fit(row.source, sourceWidth).padEnd(sourceWidth),
        (row.pageType ?? "—").padEnd(8),
        (row.score === null ? "—" : String(row.score)).padStart(5),
        row.verdict.padEnd(7),
        (row.urlSource ?? "—").padEnd(URL_SOURCE_WIDTH),
        fit(row.top.length > 0 ? row.top.join(", ") : "—", MAX_TOP),
      ].join("  "),
  );
  const width = Math.max(header.length, ...lines.map((line) => line.length));
  return [header, "-".repeat(width), ...lines];
}

function statistics(summary: BatchSummary): string[] {
  const lines: string[] = [];
  const { scores } = summary;
  lines.push(
    scores === null
      ? "Scores: no page was audited"
      : `Scores (${summary.audited} audited): min ${scores.min} · median ${scores.median} · mean ${scores.mean} · max ${scores.max}`,
  );
  lines.push(`Distribution: ${summary.distribution.map((b) => `${b.range}: ${b.pages}`).join(" | ")}`);
  if (summary.origins.length > 0) lines.push(`Pages per origin: ${originList(summary.origins)}`);
  if (summary.topFindings.length > 0) {
    lines.push(`Most frequent findings (pages): ${summary.topFindings.map((f) => `${f.id} ×${f.pages}`).join(", ")}`);
  }
  const verdicts = [`FAIL (integrity gate): ${summary.fail}`, `could not be audited: ${summary.errors}`];
  if (summary.failUnder !== null) verdicts.push(`below --fail-under ${summary.failUnder}: ${summary.belowFailUnder}`);
  lines.push(verdicts.join(" · "));
  if (summary.advisories.length > 0) {
    lines.push("", "Advisories (do not affect any score):", ...summary.advisories.map((a) => `  ⚑ ${a}`));
  }
  return lines;
}

function originList(origins: BatchSummary["origins"]): string {
  const shown = origins.slice(0, MAX_ORIGINS).map((o) => `${o.origin} ×${o.pages}`);
  const more = origins.length > MAX_ORIGINS ? ` (+${origins.length - MAX_ORIGINS} more)` : "";
  return `${shown.join(", ")}${more}`;
}

/** Keep the end of long paths (the file name matters most) and the start of other text. */
function fit(value: string, width: number): string {
  if (value.length <= width) return value;
  return value.includes("/") && !value.includes(" ") ? `…${value.slice(value.length - width + 1)}` : `${value.slice(0, width - 1)}…`;
}
