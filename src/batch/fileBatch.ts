import { readFileSync, statSync } from "node:fs";
import { auditSnapshot } from "../index.js";
import { canonicalUrl, localSnapshot, type LocalPageUrl, type LocalSiteFiles } from "../localSnapshot.js";
import { decodeHtml } from "../parse/decodeHtml.js";
import { PageLimitError } from "../parse/loadHtml.js";
import type { PageFile } from "./collectFiles.js";
import type { BatchItem } from "./tally.js";
import { urlForFile } from "./urlForFile.js";
import { UsageError } from "./usageError.js";

export interface FileBatchOptions {
  /** Each file's path is mapped onto this URL; without it, each page's own canonical URL is used. */
  baseUrl?: string;
  /** Site-level files read once and shared by every page. */
  site: LocalSiteFiles;
  maxBytes: number;
}

/** Why a file without a URL is skipped: page-type and URL heuristics need one. */
export const NO_PAGE_URL = 'no URL: add --base-url (the page has no absolute <link rel="canonical">)';

/**
 * Audit files one at a time (a generator, so only one parsed page is alive
 * at once). A file that cannot be read, or has no URL, becomes an error
 * item, not a crash, and the other files are still audited.
 */
export function* auditFiles(files: PageFile[], options: FileBatchOptions): Generator<BatchItem> {
  for (const file of files) {
    try {
      const size = statSync(file.path).size;
      if (size > options.maxBytes) {
        yield fileError(file.path, "too-large", `${size} bytes exceeds the ${options.maxBytes} byte limit (--max-bytes)`);
        continue;
      }
      const html = decodeHtml(readFileSync(file.path));
      const pageUrl = batchPageUrl(file, html, options.baseUrl);
      if (pageUrl === null) {
        yield fileError(file.path, "skipped", NO_PAGE_URL);
        continue;
      }
      const result = auditSnapshot(localSnapshot(html, pageUrl.url, options.site));
      yield { source: file.path, urlSource: pageUrl.source, result };
    } catch (error) {
      const kind = error instanceof PageLimitError ? error.kind : "io";
      yield fileError(file.path, kind, error instanceof Error ? error.message : String(error));
    }
  }
}

/** The --base-url mapping wins; else the page's absolute canonical; else no URL. */
export function batchPageUrl(file: PageFile, html: string, baseUrl: string | undefined): LocalPageUrl | null {
  if (baseUrl !== undefined) return { url: urlForFile(baseUrl, file.relative), source: "base-url" };
  const canonical = canonicalUrl(html);
  return canonical === null ? null : { url: canonical, source: "canonical" };
}

/**
 * Site files (--llms-txt, --robots-txt, --ucp-profile) describe one site, so
 * they are refused for pages whose canonical URLs span several origins.
 * This reads each file once more and keeps only its origin; files that
 * cannot be read or have no URL are left to the batch to report.
 */
export function assertOneOrigin(files: PageFile[], maxBytes: number, siteOptions: string[]): void {
  const origins = new Set<string>();
  for (const file of files) {
    const canonical = readCanonical(file, maxBytes);
    if (canonical !== null) origins.add(new URL(canonical).origin);
  }
  if (origins.size <= 1) return;
  const listed = [...origins].sort().join(", ");
  throw new UsageError(
    `site files (${siteOptions.join(", ")}) describe one site, but these pages come from ${origins.size} origins (${listed}); ` +
      "audit each site separately, or pass --base-url",
  );
}

function readCanonical(file: PageFile, maxBytes: number): string | null {
  try {
    if (statSync(file.path).size > maxBytes) return null;
    return canonicalUrl(decodeHtml(readFileSync(file.path)));
  } catch {
    return null;
  }
}

function fileError(source: string, kind: string, message: string): BatchItem {
  return { source, error: { kind, message, advisories: [] } };
}
