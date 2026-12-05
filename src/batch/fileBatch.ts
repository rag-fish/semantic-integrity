import { readFileSync, statSync } from "node:fs";
import { auditSnapshot } from "../index.js";
import { localSnapshot, type LocalSiteFiles } from "../localSnapshot.js";
import type { PageFile } from "./collectFiles.js";
import type { BatchItem } from "./tally.js";
import { urlForFile } from "./urlForFile.js";

export interface FileBatchOptions {
  baseUrl: string;
  /** Site-level files read once and shared by every page. */
  site: LocalSiteFiles;
  maxBytes: number;
}

/**
 * Audit files one at a time (a generator, so only one parsed page is alive
 * at once). A file that cannot be read becomes an error item, not a crash.
 */
export function* auditFiles(files: PageFile[], options: FileBatchOptions): Generator<BatchItem> {
  for (const file of files) {
    try {
      const size = statSync(file.path).size;
      if (size > options.maxBytes) {
        yield fileError(file.path, "too-large", `${size} bytes exceeds the ${options.maxBytes} byte limit (--max-bytes)`);
        continue;
      }
      const html = readFileSync(file.path, "utf8");
      const snapshot = localSnapshot(html, urlForFile(options.baseUrl, file.relative), options.site);
      yield { source: file.path, result: auditSnapshot(snapshot) };
    } catch (error) {
      yield fileError(file.path, "io", error instanceof Error ? error.message : String(error));
    }
  }
}

function fileError(source: string, kind: string, message: string): BatchItem {
  return { source, error: { kind, message, advisories: [] } };
}
