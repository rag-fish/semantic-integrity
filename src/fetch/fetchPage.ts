import { decodeHtml } from "../parse/decodeHtml.js";
import { PageLimitError } from "../parse/loadHtml.js";
import { allLinks, parseLlmsTxt } from "../parse/parseLlmsTxt.js";
import { stylesheetUrls } from "../parse/stylesheetLinks.js";
import type { FetchedResource, LinkCheck, LlmsTxtResult, PageSnapshot } from "../types.js";
import { checkLinks } from "./checkLinks.js";
import { classifyFetchError, httpStatusError, tooLargeError } from "./fetchErrors.js";
import { fetchLlmsTxt } from "./fetchLlmsTxt.js";
import { fetchResource, type ResourceRequest } from "./fetchResource.js";
import {
  DEFAULT_DELAY_MS,
  fetchHonoringRetryAfter,
  pacer,
  realSleep,
  requestTimer,
  type Pace,
  type Sleep,
} from "./polite.js";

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
  /** Pause before each auxiliary request, in ms (default 250). */
  delayMs?: number;
  /** Clock seam for the pauses and Retry-After waits; tests replace it. */
  sleep?: Sleep;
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
 * same-origin stylesheets, robots.txt, llms.txt (+ a bounded probe of its
 * links), llms-full.txt and the UCP business profile.
 *
 * Politeness: auxiliary requests run one at a time with a pause before each
 * (`delayMs`), and any request answered 429 with a Retry-After of at most
 * 10 s is retried once. Only the page fetch may throw; every auxiliary probe
 * degrades to "absent".
 */
export async function fetchPage(url: URL, options: FetchOptions = {}): Promise<PageSnapshot> {
  const page = await fetchPageOnly(url, options);
  const site = await fetchSite(url, options);
  return { ...page, ...site };
}

/** One page and its stylesheets, without the site-level resources. */
export type PageOnly = Omit<PageSnapshot, keyof SiteResources>;

/**
 * The page and its same-origin stylesheets. Batch audits pair this with
 * fetchSite() once per origin instead of once per page.
 */
export async function fetchPageOnly(url: URL, options: FetchOptions = {}): Promise<PageOnly> {
  const request = resourceRequest(options);
  // Stylesheets share the page's time budget: they are part of rendering it.
  const deadline = Date.now() + request.timeoutMs;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_PAGE_BYTES;
  const page = await fetchHtml(url, { ...request, maxBytes, sleep: request.sleep ?? realSleep });
  const stylesheets = await fetchStylesheets(page.html, page.finalUrl, request, deadline, paceFor(options));
  return { requestedUrl: url.toString(), fetchedAt: new Date().toISOString(), ...page, stylesheets };
}

/** robots.txt, llms.txt (+ link checks), llms-full.txt and UCP for the URL's origin. */
export async function fetchSite(url: URL, options: FetchOptions = {}): Promise<SiteResources> {
  return fetchSiteResources(url, resourceRequest(options), paceFor(options));
}

function resourceRequest(options: FetchOptions): ResourceRequest & { timeoutMs: number } {
  return {
    userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    sleep: options.sleep ?? realSleep,
  };
}

function paceFor(options: FetchOptions): Pace {
  return pacer(options.delayMs ?? DEFAULT_DELAY_MS, options.sleep ?? realSleep);
}

/**
 * robots.txt alone, after the page itself was refused: one polite request,
 * used to tell whether AI agents are invited although the edge blocks.
 */
export async function fetchRobotsTxt(url: URL, options: FetchOptions = {}): Promise<FetchedResource> {
  await paceFor(options)();
  return fetchResource(new URL("/robots.txt", url.origin).toString(), resourceRequest(options));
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
  sleep: Sleep;
}

/**
 * Fetch the page body. Throws a FetchError naming the cause: DNS, refused or
 * reset connection, TLS, timeout, HTTP status >= 400, or a body over maxBytes.
 * Throws a PageLimitError if the page nests too deeply to read its encoding.
 */
async function fetchHtml(url: URL, request: PageRequest): Promise<FetchedPage> {
  const timer = requestTimer(request.timeoutMs);
  try {
    const init: RequestInit = {
      headers: { "user-agent": request.userAgent, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
    };
    const response = await fetchHonoringRetryAfter(url, init, timer, request.sleep);
    if (response.status >= 400) {
      await response.body?.cancel();
      throw httpStatusError(url, response.status, response.statusText);
    }
    const body = await readCapped(response, url, request.maxBytes);
    const html = decodeHtml(body, response.headers.get("content-type"));
    return { finalUrl: response.url || url.toString(), statusCode: response.status, html };
  } catch (error) {
    // The page did arrive; decoding it hit the nesting limit.
    if (error instanceof PageLimitError) throw error;
    throw classifyFetchError(error, url, request.timeoutMs);
  } finally {
    timer.stop();
  }
}

/** Read the body, aborting as soon as it exceeds maxBytes. */
async function readCapped(response: Response, url: URL, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw tooLargeError(url, maxBytes);
  }
  if (response.body === null) return new Uint8Array();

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
  return Buffer.concat(chunks);
}

async function fetchStylesheets(
  html: string,
  pageUrl: string,
  request: ResourceRequest,
  deadline: number,
  pace: Pace,
): Promise<FetchedResource[]> {
  const sheets: FetchedResource[] = [];
  for (const url of stylesheetUrls(html, pageUrl)) {
    await pace();
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    sheets.push(await fetchResource(url, { ...request, timeoutMs: remainingMs, maxBytes: STYLESHEET_MAX_BYTES }));
  }
  return sheets;
}

export type SiteResources = Pick<PageSnapshot, "llmsTxt" | "llmsFullTxt" | "llmsLinkChecks" | "robotsTxt" | "ucpProfile">;

/** Per-stylesheet cap; a truncated sheet is still parsed up to the cap. */
const STYLESHEET_MAX_BYTES = 500 * 1024;

/** UCP business profiles are JSON documents; 64 KiB is ample. */
const UCP_PROFILE_MAX_BYTES = 64 * 1024;

async function fetchSiteResources(url: URL, request: ResourceRequest, pace: Pace): Promise<SiteResources> {
  const at = (path: string) => new URL(path, url.origin).toString();
  await pace();
  const robotsTxt = await fetchResource(at("/robots.txt"), request);
  await pace();
  const llmsTxt = await fetchLlmsTxt(url, request);
  await pace();
  const llmsFullTxt = await fetchResource(at("/llms-full.txt"), { ...request, maxBytes: 0 });
  await pace();
  const ucpProfile = await fetchResource(at("/.well-known/ucp"), { ...request, maxBytes: UCP_PROFILE_MAX_BYTES });
  const llmsLinkChecks = await checkLlmsTxtLinks(llmsTxt, request, pace);
  return { llmsTxt, llmsFullTxt, llmsLinkChecks, robotsTxt, ucpProfile };
}

async function checkLlmsTxtLinks(llmsTxt: LlmsTxtResult, request: ResourceRequest, pace: Pace): Promise<LinkCheck[]> {
  if (!llmsTxt.present || llmsTxt.body === undefined) return [];
  const urls = allLinks(parseLlmsTxt(llmsTxt.body, llmsTxt.url))
    .map((link) => link.resolvedUrl)
    .filter((resolved): resolved is string => resolved !== null);
  return checkLinks(urls, request, pace);
}
