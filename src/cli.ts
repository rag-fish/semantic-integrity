#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { basename, relative, sep } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { audit, auditSnapshot } from "./index.js";
import { collectFiles, DEFAULT_INCLUDE, DEFAULT_MAX_FILES } from "./batch/collectFiles.js";
import { assertOneOrigin, auditFiles } from "./batch/fileBatch.js";
import { auditUrls, parseUrlList } from "./batch/liveBatch.js";
import { runBatch } from "./batch/runBatch.js";
import { batchExitCode } from "./batch/tally.js";
import { urlForFile } from "./batch/urlForFile.js";
import { UsageError } from "./batch/usageError.js";
import { FetchError } from "./fetch/fetchErrors.js";
import { DEFAULT_MAX_PAGE_BYTES } from "./fetch/fetchPage.js";
import {
  localPageUrl,
  localSnapshot,
  pageUrlAdvisory,
  type LocalPageUrl,
  type LocalSiteFiles,
} from "./localSnapshot.js";
import { decodeHtml } from "./parse/decodeHtml.js";
import { batchBlockedGuidance, blockedGuidance } from "./report/renderFetchError.js";
import { renderJson } from "./report/renderJson.js";
import { renderText } from "./report/renderText.js";
import { terminalSafe } from "./report/terminalSafe.js";
import type { AuditResult } from "./types.js";

type Format = "text" | "json" | "jsonl";

interface CliOptions {
  json?: boolean;
  format: Format;
  minScore?: number;
  failUnder?: number;
  timeout?: number;
  maxBytes?: number;
  delay?: number;
  userAgent?: string;
  file?: boolean;
  stdin?: boolean;
  url?: string;
  baseUrl?: string;
  recursive?: boolean;
  include: string[];
  exclude: string[];
  maxFiles: number;
  details?: boolean;
  urls?: string;
  allowCrossOrigin?: boolean;
  llmsTxt?: string;
  robotsTxt?: string;
  ucpProfile?: string;
}

const program = new Command();

program
  .name("semantic-integrity")
  .description("Audit whether a webpage is understandable, citable, and truthful for AI answer engines.")
  .version(packageVersion())
  .argument("[targets...]", "a URL; or local HTML files/directories with --file (omit with --stdin)")
  .option("--json", "output machine-readable JSON (same as --format json)")
  .option("--format <format>", "text | json (one page) | jsonl (batch: one line per page + summary)", parseFormat, "text")
  .option("--min-score <n>", "exit with code 1 if the score is below this threshold (0-100)", parseScore)
  .option("--fail-under <n>", "exit with code 1 if any page scores below this (0-100)", parseScore)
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
  .option("--file", "audit local HTML files without any network access")
  .option("-r, --recursive", "with --file: walk directories for *.html/*.htm (symlinks are not followed)")
  .option("--include <glob>", "with -r: only files matching this glob (repeatable; default *.html, *.htm)", collect, [])
  .option("--exclude <glob>", "with -r: skip files/directories matching this glob (repeatable)", collect, [])
  .option("--max-files <n>", `refuse batches of more than n files or URLs (default ${DEFAULT_MAX_FILES})`, parsePositiveInt)
  .option(
    "--base-url <url>",
    "batch: URL that each file's path (relative to its directory argument) is mapped onto; optional, defaults to each page's canonical",
  )
  .option("--details", "batch, text format: print every page's full report before the summary")
  .option("--urls <file>", "live batch: audit the URLs listed in a file (one per line, # comments), one at a time")
  .option("--allow-cross-origin", "with --urls: allow URLs from more than one origin")
  .option("--stdin", "audit HTML read from standard input, without any network access")
  .option(
    "--url <url>",
    "one page from --file/--stdin: the URL it is served at, for resolving links (default http://localhost/…)",
  )
  .option("--llms-txt <path>", "with --file/--stdin: local llms.txt for the site (read once per batch)")
  .option("--robots-txt <path>", "with --file/--stdin: local robots.txt for the site (read once per batch)")
  .option("--ucp-profile <path>", "with --file/--stdin: local /.well-known/ucp profile for the site")
  // Usage errors exit 2, like I/O errors; only --help and --version exit 0.
  .exitOverride((error) => process.exit(error.exitCode === 0 ? 0 : 2))
  .action(async (targets: string[], opts: CliOptions) => {
    try {
      process.exitCode = await main(targets, opts);
    } catch (error) {
      reportFailure(error, targets[0]);
      process.exitCode = 2;
    }
  });

program.parseAsync();

async function main(targets: string[], opts: CliOptions): Promise<number> {
  const format: Format = opts.json ? "json" : opts.format;
  const threshold = opts.failUnder ?? opts.minScore ?? null;
  if (opts.urls !== undefined) return urlBatch(targets, opts, format, threshold);
  if (opts.file && isBatch(targets)) return fileBatch(targets, opts, format, threshold);
  if (format === "jsonl") throw new UsageError("--format jsonl is for batches; use --format json for one page");

  const result = await auditOne(targets, opts);
  process.stdout.write((format === "json" ? renderJson(result) : renderText(result)) + "\n");
  return threshold !== null && result.score.total < threshold ? 1 : 0;
}

/**
 * package.json is the only place the version is written; it sits one level
 * above both src/ and dist/. A copied dist/ without it must still audit.
 */
function packageVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    return manifest.version;
  } catch {
    return "unknown";
  }
}

/** Several files, or a directory, make a batch; one file keeps the single-page report. */
function isBatch(targets: string[]): boolean {
  if (targets.length !== 1) return targets.length > 1;
  try {
    return statSync(targets[0] ?? "").isDirectory();
  } catch {
    return false;
  }
}

async function fileBatch(targets: string[], opts: CliOptions, format: Format, threshold: number | null) {
  if (format === "json") throw new UsageError("a batch prints one JSON object per page: use --format jsonl");
  if (opts.url !== undefined) throw new UsageError("--url names one page; for a batch use --base-url");
  // Validate --base-url before any file is read; without it each page's canonical URL is used.
  if (opts.baseUrl !== undefined) urlForFile(opts.baseUrl, "");
  const files = collectFiles(targets, {
    recursive: opts.recursive ?? false,
    include: opts.include.length > 0 ? opts.include : DEFAULT_INCLUDE,
    exclude: opts.exclude,
    maxFiles: opts.maxFiles ?? DEFAULT_MAX_FILES,
  });
  if (files.length === 0) throw new UsageError("no files to audit (check --include/--exclude)");
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_PAGE_BYTES;
  const siteOptions = givenSiteOptions(opts);
  // With --base-url every page shares its origin; otherwise the canonicals decide.
  if (opts.baseUrl === undefined && siteOptions.length > 0) assertOneOrigin(files, maxBytes, siteOptions);
  const items = auditFiles(files, { baseUrl: opts.baseUrl, site: readSiteFiles(opts), maxBytes });
  const summary = await runBatch(items, batchOutput(opts, format, threshold));
  return batchExitCode(summary);
}

/**
 * Live batch: same polite client as a single audit (honest User-Agent,
 * pauses, Retry-After), one page at a time, site resources once per origin.
 */
async function urlBatch(targets: string[], opts: CliOptions, format: Format, threshold: number | null) {
  if (format === "json") throw new UsageError("a batch prints one JSON object per page: use --format jsonl");
  if (targets.length > 0 || opts.file || opts.stdin) {
    throw new UsageError("--urls takes its URLs from the file; give no other targets, --file or --stdin");
  }
  const urls = parseUrlList(readFileSync(opts.urls ?? "", "utf8"), {
    allowCrossOrigin: opts.allowCrossOrigin ?? false,
    maxUrls: opts.maxFiles ?? DEFAULT_MAX_FILES,
  });
  const items = auditUrls(urls, {
    timeoutMs: opts.timeout,
    maxBytes: opts.maxBytes,
    delayMs: opts.delay,
    userAgent: opts.userAgent,
  });
  const summary = await runBatch(items, batchOutput(opts, format, threshold));
  if (summary.blocked > 0) process.stderr.write(`\n${batchBlockedGuidance(summary.blocked).join("\n")}\n`);
  return batchExitCode(summary);
}

function batchOutput(opts: CliOptions, format: Format, threshold: number | null) {
  return {
    format: format === "jsonl" ? ("jsonl" as const) : ("text" as const),
    details: opts.details ?? false,
    failUnder: threshold,
    write: (chunk: string) => void process.stdout.write(chunk),
  };
}

async function auditOne(targets: string[], opts: CliOptions): Promise<AuditResult> {
  if (opts.stdin) {
    if (opts.file || targets.length > 0) {
      throw new UsageError("--stdin reads the page from standard input; give no target and no --file");
    }
    const html = decodeHtml(await readStdin(opts.maxBytes ?? DEFAULT_MAX_PAGE_BYTES));
    return auditLocal(html, opts, operatorUrl(opts), "http://localhost/stdin.html");
  }
  const [target] = targets;
  if (target === undefined) throw new UsageError("missing target: a URL, files with --file, or --stdin");
  if (opts.file) {
    return auditLocal(
      decodeHtml(readFileSync(target)),
      opts,
      operatorUrl(opts, target),
      `http://localhost/${basename(target)}`,
    );
  }
  if (targets.length > 1) throw new UsageError("one URL at a time; for several, list them in a file and use --urls");
  return audit(target, {
    timeoutMs: opts.timeout,
    maxBytes: opts.maxBytes,
    delayMs: opts.delay,
    userAgent: opts.userAgent,
  });
}

/**
 * One local page: --url, else its canonical URL, else the fallback; the
 * report says which was used.
 */
function auditLocal(html: string, opts: CliOptions, given: LocalPageUrl | undefined, fallback: string): AuditResult {
  const pageUrl = localPageUrl(html, given, fallback);
  const result = auditSnapshot(localSnapshot(html, pageUrl.url, readSiteFiles(opts)));
  const advisory = pageUrlAdvisory(pageUrl);
  return advisory === null ? result : { ...result, advisories: [advisory, ...result.advisories] };
}

/** The URL the operator chose: --url, or the file's path mapped onto --base-url. */
function operatorUrl(opts: CliOptions, path?: string): LocalPageUrl | undefined {
  if (opts.url !== undefined) return { url: opts.url, source: "url" };
  if (opts.baseUrl !== undefined && path !== undefined) {
    return { url: urlForFile(opts.baseUrl, relative(process.cwd(), path).split(sep).join("/")), source: "base-url" };
  }
  return undefined;
}

/** The site-file options given on the command line, by flag name. */
function givenSiteOptions(opts: CliOptions): string[] {
  const flags: [string, string | undefined][] = [
    ["--llms-txt", opts.llmsTxt],
    ["--robots-txt", opts.robotsTxt],
    ["--ucp-profile", opts.ucpProfile],
  ];
  return flags.filter(([, path]) => path !== undefined).map(([flag]) => flag);
}

/** Site-level files are read once, then shared by every page. */
function readSiteFiles(opts: CliOptions): LocalSiteFiles {
  const read = (path: string | undefined) => (path === undefined ? undefined : readFileSync(path, "utf8"));
  return { llmsTxt: read(opts.llmsTxt), robotsTxt: read(opts.robotsTxt), ucpProfile: read(opts.ucpProfile) };
}

function reportFailure(error: unknown, target: string | undefined): void {
  const message = error instanceof Error ? error.message : String(error);
  const lines = [`Error: ${message}`];
  if (error instanceof UsageError) lines.push("Run with --help for usage.");
  if (error instanceof FetchError && target !== undefined) {
    const guidance = blockedGuidance(error, target);
    if (guidance.length > 0) lines.push("", ...guidance);
    if (error.advisories.length > 0) {
      lines.push("", "Advisory (does not affect any score):", ...error.advisories.map((a) => `  ⚑ ${a}`));
    }
  }
  process.stderr.write(lines.map(terminalSafe).join("\n") + "\n");
}

/** All of standard input, refusing more than maxBytes. */
async function readStdin(maxBytes: number): Promise<Buffer> {
  if (process.stdin.isTTY) {
    throw new UsageError("--stdin expects HTML piped in, e.g. curl -s <url> | semantic-integrity --stdin --url <url>");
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
  return Buffer.concat(chunks);
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, ...value.split(",").map((glob) => glob.trim()).filter(Boolean)];
}

function parseFormat(value: string): Format {
  if (value !== "text" && value !== "json" && value !== "jsonl") {
    throw new InvalidArgumentError("must be text, json or jsonl");
  }
  return value;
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
