#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { audit, auditSnapshot } from "./index.js";
import { FetchError } from "./fetch/fetchErrors.js";
import { DEFAULT_MAX_PAGE_BYTES, validateUrl } from "./fetch/fetchPage.js";
import { blockedGuidance } from "./report/renderFetchError.js";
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
  stdin?: boolean;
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
  .argument("[target]", "URL of the page to audit, or a local HTML file with --file (omit with --stdin)")
  .option("--json", "output machine-readable JSON instead of a text report")
  .option("--min-score <n>", "exit with code 1 if the score is below this threshold (0-100)", parseScore)
  .option("--timeout <ms>", "network timeout in milliseconds", (v) => Number.parseInt(v, 10))
  .option("--max-bytes <n>", "refuse pages larger than this many bytes (default 5 MB)", parsePositiveInt)
  .option(
    "--user-agent <ua>",
    "User-Agent header to send (default: semantic-integrity/<version> with the repository URL)",
    parseUserAgent,
  )
  .option(
    "--delay <ms>",
    "pause before each auxiliary request (robots.txt, llms.txt, CSS, links); default 250",
    parseDelay,
  )
  .option("--file", "audit a local HTML file without any network access")
  .option("--stdin", "audit HTML read from standard input, without any network access")
  .option(
    "--url <url>",
    "with --file/--stdin: the URL the page is served at, for resolving links (default http://localhost/…)",
  )
  .option("--llms-txt <path>", "with --file/--stdin: local llms.txt to use for the site")
  .option("--robots-txt <path>", "with --file/--stdin: local robots.txt to use for the site")
  .option("--ucp-profile <path>", "with --file/--stdin: local /.well-known/ucp profile for the site")
  .action(async (target: string | undefined, opts: CliOptions) => {
    try {
      const result = await run(target, opts);
      process.stdout.write((opts.json ? renderJson(result) : renderText(result)) + "\n");
      if (opts.minScore !== undefined && result.score.total < opts.minScore) {
        process.exitCode = 1;
      }
    } catch (error) {
      reportFailure(error, target);
      process.exitCode = 2;
    }
  });

program.parseAsync();

async function run(target: string | undefined, opts: CliOptions): Promise<AuditResult> {
  if (opts.stdin) {
    if (opts.file || target !== undefined) {
      throw new Error("--stdin reads the page from standard input; give no target and no --file");
    }
    const html = await readStdin(opts.maxBytes ?? DEFAULT_MAX_PAGE_BYTES);
    return auditLocalHtml(html, opts.url ?? "http://localhost/stdin.html", opts);
  }
  if (target === undefined) throw new Error("missing target: a URL, a file with --file, or --stdin");
  if (opts.file) {
    return auditLocalHtml(readFileSync(target, "utf8"), opts.url ?? `http://localhost/${basename(target)}`, opts);
  }
  return audit(target, {
    timeoutMs: opts.timeout,
    maxBytes: opts.maxBytes,
    delayMs: opts.delay,
    userAgent: opts.userAgent,
  });
}

function reportFailure(error: unknown, target: string | undefined): void {
  const message = error instanceof Error ? error.message : String(error);
  const lines = [`Error: ${message}`];
  if (error instanceof FetchError && target !== undefined) {
    const guidance = blockedGuidance(error, target);
    if (guidance.length > 0) lines.push("", ...guidance);
    if (error.advisories.length > 0) {
      lines.push("", "Advisory (does not affect any score):", ...error.advisories.map((a) => `  ⚑ ${a}`));
    }
  }
  process.stderr.write(lines.join("\n") + "\n");
}

/** All of standard input as UTF-8, refusing more than maxBytes. */
async function readStdin(maxBytes: number): Promise<string> {
  if (process.stdin.isTTY) {
    throw new Error("--stdin expects HTML piped in, e.g. curl -s <url> | semantic-integrity --stdin --url <url>");
  }
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    received += buffer.byteLength;
    if (received > maxBytes) {
      throw new Error(`Standard input exceeds the ${maxBytes} byte limit (raise it with --max-bytes)`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Offline audit of HTML from a file or stdin: the same pure pipeline as a
 * live audit, with site resources read from disk. Resources not supplied
 * count as "not checked".
 */
function auditLocalHtml(html: string, url: string, opts: CliOptions): AuditResult {
  const pageUrl = validateUrl(url);
  const resource = (file: string | undefined, sitePath: string): FetchedResource | undefined =>
    file === undefined
      ? undefined
      : { url: new URL(sitePath, pageUrl).toString(), statusCode: 200, body: readFileSync(file, "utf8") };

  const llmsTxt = resource(opts.llmsTxt, "/llms.txt");
  const snapshot: PageSnapshot = {
    requestedUrl: pageUrl.toString(),
    finalUrl: pageUrl.toString(),
    statusCode: 200,
    html,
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
