#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { audit, auditSnapshot } from "./index.js";
import { validateUrl } from "./fetch/fetchPage.js";
import { renderJson } from "./report/renderJson.js";
import { renderText } from "./report/renderText.js";
import type { AuditResult, FetchedResource, PageSnapshot } from "./types.js";

interface CliOptions {
  json?: boolean;
  minScore?: number;
  timeout?: number;
  maxBytes?: number;
  delay?: number;
  userAgent?: string;
  file?: boolean;
  url?: string;
  llmsTxt?: string;
  robotsTxt?: string;
  ucpProfile?: string;
}

const program = new Command();

program
  .name("semantic-integrity")
  .description("Audit whether a webpage is understandable, citable, and truthful for AI answer engines.")
  .version("0.2.0")
  .argument("<target>", "URL of the page to audit, or a local HTML file with --file")
  .option("--json", "output machine-readable JSON instead of a text report")
  .option("--min-score <n>", "exit with code 1 if the score is below this threshold (0-100)", parseScore)
  .option("--timeout <ms>", "network timeout in milliseconds", (v) => Number.parseInt(v, 10))
  .option("--max-bytes <n>", "refuse pages larger than this many bytes (default 5 MB)", parsePositiveInt)
  .option(
    "--user-agent <ua>",
    "User-Agent header to send (default: semantic-integrity/<version> with the repository URL)",
    parseUserAgent,
  )
  .option("--delay <ms>", "pause before each auxiliary request (robots.txt, llms.txt, CSS, links); default 250", parseDelay)
  .option("--file", "audit a local HTML file without any network access")
  .option("--url <url>", "with --file: the URL the page would be served at (default http://localhost/<file>)")
  .option("--llms-txt <path>", "with --file: local llms.txt to use for the site")
  .option("--robots-txt <path>", "with --file: local robots.txt to use for the site")
  .option("--ucp-profile <path>", "with --file: local /.well-known/ucp profile to use for the site")
  .action(async (target: string, opts: CliOptions) => {
    try {
      const result = opts.file
        ? auditFile(target, opts)
        : await audit(target, {
            timeoutMs: opts.timeout,
            maxBytes: opts.maxBytes,
            delayMs: opts.delay,
            userAgent: opts.userAgent,
          });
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

/**
 * Offline audit of local files: the same pure pipeline as a live audit, with
 * site resources read from disk. Resources not supplied count as "not checked".
 */
function auditFile(path: string, opts: CliOptions): AuditResult {
  const pageUrl = validateUrl(opts.url ?? `http://localhost/${basename(path)}`);
  const resource = (file: string | undefined, sitePath: string): FetchedResource | undefined =>
    file === undefined
      ? undefined
      : { url: new URL(sitePath, pageUrl).toString(), statusCode: 200, body: readFileSync(file, "utf8") };

  const llmsTxt = resource(opts.llmsTxt, "/llms.txt");
  const snapshot: PageSnapshot = {
    requestedUrl: pageUrl.toString(),
    finalUrl: pageUrl.toString(),
    statusCode: 200,
    html: readFileSync(path, "utf8"),
    fetchedAt: new Date().toISOString(),
    llmsTxt: { present: llmsTxt !== undefined, url: new URL("/llms.txt", pageUrl).toString(), body: llmsTxt?.body },
    robotsTxt: resource(opts.robotsTxt, "/robots.txt"),
    ucpProfile: resource(opts.ucpProfile, "/.well-known/ucp"),
  };
  return auditSnapshot(snapshot);
}

function parsePositiveInt(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n <= 0) throw new InvalidArgumentError("must be a positive integer");
  return n;
}

/**
 * The operator's own User-Agent, sent as given. There are deliberately no
 * presets: this tool identifies itself and does not imitate browsers.
 */
function parseUserAgent(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || /[\r\n]/.test(trimmed)) {
    throw new InvalidArgumentError("must be a non-empty single line");
  }
  return trimmed;
}

function parseDelay(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 0) throw new InvalidArgumentError("must be a non-negative integer (milliseconds)");
  return n;
}

/** Validate the --min-score value at parse time. */
function parseScore(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 0 || n > 100) {
    throw new InvalidArgumentError("must be an integer between 0 and 100");
  }
  return n;
}
