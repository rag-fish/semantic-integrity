import { allLinks, parseLlmsTxt } from "../parse/parseLlmsTxt.js";
import { stylesheetUrls } from "../parse/stylesheetLinks.js";
import type { FetchedResource, LinkCheck, LlmsTxtResult, PageSnapshot } from "../types.js";
import { checkLinks } from "./checkLinks.js";
import { fetchLlmsTxt } from "./fetchLlmsTxt.js";
import { fetchResource } from "./fetchResource.js";

const DEFAULT_USER_AGENT =
  "semantic-integrity/0.2 (+https://github.com/rag-fish/semantic-integrity)";
const DEFAULT_TIMEOUT_MS = 15_000;

export interface FetchOptions {
  userAgent?: string;
  timeoutMs?: number;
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

  const page = await fetchHtml(url, userAgent, timeoutMs);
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

async function fetchHtml(url: URL, userAgent: string, timeoutMs: number): Promise<FetchedPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { "user-agent": userAgent, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: controller.signal,
    });
    const html = await response.text();
    return { finalUrl: response.url || url.toString(), statusCode: response.status, html };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Request to ${url.toString()} timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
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
