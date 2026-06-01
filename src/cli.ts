#!/usr/bin/env node
import { Command } from "commander";
import { audit } from "./index.js";
import { renderJson } from "./report/renderJson.js";
import { renderText } from "./report/renderText.js";

const program = new Command();

program
  .name("semantic-integrity")
  .description("Audit whether a webpage is understandable, citable, and truthful for AI answer engines.")
  .version("0.1.0")
  .argument("<url>", "URL of the page to audit")
  .option("--json", "output machine-readable JSON instead of a text report")
  .option("--min-score <n>", "exit with code 1 if the score is below this threshold (0-100)", parseScore)
  .option("--timeout <ms>", "network timeout in milliseconds", (v) => Number.parseInt(v, 10))
  .action(async (url: string, opts: { json?: boolean; minScore?: number; timeout?: number }) => {
    try {
      const result = await audit(url, { timeoutMs: opts.timeout });
      process.stdout.write((opts.json ? renderJson(result) : renderText(result)) + "\n");
      if (opts.minScore !== undefined && result.score.total < opts.minScore) {
        process.exitCode = 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Error: ${message}\n`);
      process.exitCode = 2;
    }
  });

program.parseAsync();

/** Validate the --min-score value at parse time. */
function parseScore(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 0 || n > 100) {
    throw new Error("--min-score must be an integer between 0 and 100");
  }
  return n;
}
