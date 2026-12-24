import { renderText } from "../report/renderText.js";
import { terminalSafe } from "../report/terminalSafe.js";
import { pageLine, renderBatchSummary, summaryLine } from "./renderBatch.js";
import { addToTally, newTally, summarize, type BatchItem, type BatchSummary } from "./tally.js";

export interface BatchRunOptions {
  format: "text" | "jsonl";
  /** Text format: print each page's full report as it is audited. */
  details: boolean;
  failUnder: number | null;
  write: (chunk: string) => void;
}

/**
 * Consume audited pages one at a time, writing JSONL lines or full reports
 * as they arrive; only a small row per page is kept for the summary.
 */
export async function runBatch(
  items: Iterable<BatchItem> | AsyncIterable<BatchItem>,
  options: BatchRunOptions,
): Promise<BatchSummary> {
  const tally = newTally();
  for await (const item of items) {
    addToTally(tally, item);
    if (options.format === "jsonl") {
      options.write(`${pageLine(item)}\n`);
    } else if (options.details) {
      options.write(`${detailBlock(item)}\n\n`);
    }
  }
  const summary = summarize(tally, options.failUnder);
  options.write(
    options.format === "jsonl" ? `${summaryLine(summary)}\n` : `${renderBatchSummary(tally.rows, summary)}\n`,
  );
  return summary;
}

function detailBlock(item: BatchItem): string {
  const title = `=== ${item.source}`;
  if ("result" in item) return `${terminalSafe(title)}\n${renderText(item.result)}`;
  const notes = item.error.advisories.map((advisory) => `  ⚑ ${advisory}`);
  return [title, `Error (${item.error.kind}): ${item.error.message}`, ...notes].map(terminalSafe).join("\n");
}
