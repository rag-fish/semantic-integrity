import type { PageSnapshot } from "../types.js";
import { fetchLlmsTxt } from "./fetchLlmsTxt.js";

const DEFAULT_USER_AGENT =
  "semantic-integrity/0.1 (+https://github.com/rag-fish/semantic-integrity)";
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

/** Fetch the page HTML and probe for /llms.txt. */
export async function fetchPage(url: URL, options: FetchOptions = {}): Promise<PageSnapshot> {
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { "user-agent": userAgent, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: controller.signal,
    });
    const html = await response.text();
    const llmsTxt = await fetchLlmsTxt(url, userAgent, timeoutMs);
    return {
      requestedUrl: url.toString(),
      finalUrl: response.url || url.toString(),
      statusCode: response.status,
      html,
      fetchedAt: new Date().toISOString(),
      llmsTxt,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Request to ${url.toString()} timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
