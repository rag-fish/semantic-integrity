import { allLinks, parseLlmsTxt } from "../parse/parseLlmsTxt.js";
import { stylesheetUrls } from "../parse/stylesheetLinks.js";
import type { FetchedResource, LinkCheck, LlmsTxtResult, PageSnapshot } from "../types.js";
import { checkLinks } from "./checkLinks.js";
import { classifyFetchError, httpStatusError, tooLargeError } from "./fetchErrors.js";
import { fetchLlmsTxt } from "./fetchLlmsTxt.js";
import { fetchResource } from "./fetchResource.js";

const DEFAULT_USER_AGENT =
  "semantic-integrity/0.2 (+https://github.com/rag-fish/semantic-integrity)";
const DEFAULT_TIMEOUT_MS = 15_000;
/** Largest page body read before the audit is refused. */
export const DEFAULT_MAX_PAGE_BYTES = 5 * 1024 * 1024;

export interface FetchOptions {
  userAgent?: string;
  timeoutMs?: number;
  /** Page body size limit in bytes (default 5 MB). */
  maxBytes?: number;
}

/**
 * Validate and normalize a user-supplied URL.
 * Security: we accept only http(s). This blocks file://, data:, javascript:
 * and similar schemes from being passed straight into fetch().
 */
export function validateUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported protocol "${url.protocol}". Use http or https.`);
  }
  return url;
}

/**
 * Fetch the page HTML, then the site-level resources the analyzers need:
 * llms.txt (+ a bounded probe of its links), llms-full.txt, robots.txt,
 * the UCP business profile, and same-origin stylesheets.
 * Only the page fetch may throw; every auxiliary probe degrades to "absent".
 */
export async function fetchPage(url: URL, options: FetchOptions = {}): Promise<PageSnapshot> {
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Stylesheets share the page's time budget: they are part of rendering it.
  const deadline = Date.now() + timeoutMs;

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_PAGE_BYTES;
  const page = await fetchHtml(url, { userAgent, timeoutMs, maxBytes });
  const [site, stylesheets] = await Promise.all([
    fetchSiteResources(url, userAgent, timeoutMs),
    fetchStylesheets(page.html, page.finalUrl, userAgent, deadline),
  ]);
  return {
    requestedUrl: url.toString(),
    fetchedAt: new Date().toISOString(),
    ...page,
    ...site,
    stylesheets,
  };
}

interface FetchedPage {
  finalUrl: string;
  statusCode: number;
  html: string;
}

interface PageRequest {
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
}

/**
 * Fetch the page body. Throws a FetchError naming the cause: DNS, refused or
 * reset connection, TLS, timeout, HTTP status >= 400, or a body over maxBytes.
 */
async function fetchHtml(url: URL, request: PageRequest): Promise<FetchedPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { "user-agent": request.userAgent, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: controller.signal,
    });
    if (response.status >= 400) {
      await response.body?.cancel();
      throw httpStatusError(url, response.status, response.statusText);
    }
    const html = await readCapped(response, url, request.maxBytes);
    return { finalUrl: response.url || url.toString(), statusCode: response.status, html };
  } catch (error) {
    throw classifyFetchError(error, url, request.timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}

/** Read the body as UTF-8, aborting as soon as it exceeds maxBytes. */
async function readCapped(response: Response, url: URL, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw tooLargeError(url, maxBytes);
  }
  if (response.body === null) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw tooLargeError(url, maxBytes);
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

async function fetchStylesheets(
  html: string,
  pageUrl: string,
  userAgent: string,
  deadline: number,
): Promise<FetchedResource[]> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return [];
  const urls = stylesheetUrls(html, pageUrl);
  return Promise.all(
    urls.map((url) => fetchResource(url, { userAgent, timeoutMs: remainingMs, maxBytes: STYLESHEET_MAX_BYTES })),
  );
}

type SiteResources = Pick<PageSnapshot, "llmsTxt" | "llmsFullTxt" | "llmsLinkChecks" | "robotsTxt" | "ucpProfile">;

/** Per-stylesheet cap; a truncated sheet is still parsed up to the cap. */
const STYLESHEET_MAX_BYTES = 500 * 1024;

/** UCP business profiles are JSON documents; 64 KiB is ample. */
const UCP_PROFILE_MAX_BYTES = 64 * 1024;

async function fetchSiteResources(url: URL, userAgent: string, timeoutMs: number): Promise<SiteResources> {
  const origin = url.origin;
  const [llmsTxt, llmsFullTxt, robotsTxt, ucpProfile] = await Promise.all([
    fetchLlmsTxt(url, userAgent, timeoutMs),
    fetchResource(new URL("/llms-full.txt", origin).toString(), { userAgent, timeoutMs, maxBytes: 0 }),
    fetchResource(new URL("/robots.txt", origin).toString(), { userAgent, timeoutMs }),
    fetchResource(new URL("/.well-known/ucp", origin).toString(), {
      userAgent,
      timeoutMs,
      maxBytes: UCP_PROFILE_MAX_BYTES,
    }),
  ]);
  const llmsLinkChecks = await checkLlmsTxtLinks(llmsTxt, userAgent, timeoutMs);
  return { llmsTxt, llmsFullTxt, llmsLinkChecks, robotsTxt, ucpProfile };
}

async function checkLlmsTxtLinks(llmsTxt: LlmsTxtResult, userAgent: string, timeoutMs: number): Promise<LinkCheck[]> {
  if (!llmsTxt.present || llmsTxt.body === undefined) return [];
  const urls = allLinks(parseLlmsTxt(llmsTxt.body, llmsTxt.url))
    .map((link) => link.resolvedUrl)
    .filter((resolved): resolved is string => resolved !== null);
  return checkLinks(urls, userAgent, timeoutMs);
}
