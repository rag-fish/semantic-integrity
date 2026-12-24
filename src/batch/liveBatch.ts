import { auditSnapshot, edgeBlockAdvisoryFor } from "../index.js";
import { FetchError, isEdgeRefusal } from "../fetch/fetchErrors.js";
import { fetchPageOnly, fetchSite, validateUrl, type FetchOptions, type SiteResources } from "../fetch/fetchPage.js";
import { DEFAULT_DELAY_MS, pacer, realSleep } from "../fetch/polite.js";
import { PageLimitError } from "../parse/loadHtml.js";
import { looksBlocked } from "../report/renderFetchError.js";
import type { BatchItem } from "./tally.js";
import { UsageError } from "./usageError.js";

/**
 * Parse a --urls file: one URL per line; blank lines and "#" comments are
 * ignored, duplicates dropped. All URLs must share the first URL's origin
 * unless cross-origin batches are allowed explicitly.
 */
export function parseUrlList(text: string, options: { allowCrossOrigin: boolean; maxUrls: number }): URL[] {
  const urls: URL[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    let url: URL;
    try {
      url = validateUrl(line);
    } catch (error) {
      throw new UsageError(`--urls line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (seen.has(url.toString())) return;
    seen.add(url.toString());
    const first = urls[0];
    if (first !== undefined && url.origin !== first.origin && !options.allowCrossOrigin) {
      throw new UsageError(
        `--urls line ${index + 1}: ${url.origin} differs from ${first.origin}; batches stay on one origin unless --allow-cross-origin`,
      );
    }
    urls.push(url);
    if (urls.length > options.maxUrls) {
      throw new UsageError(`more than ${options.maxUrls} URLs; split the list or raise --max-files`);
    }
  });
  if (urls.length === 0) throw new UsageError("--urls lists no URL");
  return urls;
}

/**
 * Audit URLs one at a time, pausing `delayMs` before each page after the
 * first. Site-level resources are fetched once per origin. Once an origin
 * answers 429 (after the one Retry-After retry), its remaining URLs are
 * skipped without another request: a rate limit means "slow down", not
 * "try the next page".
 */
export async function* auditUrls(urls: URL[], options: FetchOptions = {}): AsyncGenerator<BatchItem> {
  const pace = pacer(options.delayMs ?? DEFAULT_DELAY_MS, options.sleep ?? realSleep);
  const sites = new Map<string, SiteResources>();
  const advisories = new Map<string, string | null>();
  const rateLimited = new Set<string>();

  for (const [index, url] of urls.entries()) {
    const source = url.toString();
    if (rateLimited.has(url.origin)) {
      const message = `not requested: ${url.origin} answered 429 earlier in this batch`;
      yield { source, error: { kind: "skipped", message, advisories: [], blocked: true } };
      continue;
    }
    if (index > 0) await pace();
    try {
      const page = await fetchPageOnly(url, options);
      let site = sites.get(url.origin);
      if (site === undefined) {
        site = await fetchSite(url, options);
        sites.set(url.origin, site);
      }
      yield { source, urlSource: "url", result: auditSnapshot({ ...page, ...site }) };
    } catch (error) {
      if (error instanceof PageLimitError) {
        yield { source, error: { kind: error.kind, message: error.message, advisories: [] } };
        continue;
      }
      if (!(error instanceof FetchError)) throw error;
      if (error.status === 429) rateLimited.add(url.origin);
      const notes = [...error.advisories];
      if (isEdgeRefusal(error)) {
        if (!advisories.has(url.origin)) advisories.set(url.origin, await edgeBlockAdvisoryFor(url, options));
        const advisory = advisories.get(url.origin);
        if (advisory) notes.push(advisory);
      }
      yield { source, error: { kind: error.kind, message: error.message, advisories: notes, blocked: looksBlocked(error) } };
    }
  }
}
