import type { LinkCheck } from "../types.js";
import { fetchResource } from "./fetchResource.js";

/** Upper bound on links probed per audit, to keep the run fast and polite. */
export const MAX_LINK_CHECKS = 10;

/**
 * Probe the reachability of up to MAX_LINK_CHECKS links. HEAD first; servers
 * that reject HEAD (405/501) get one GET that does not read the body.
 */
export async function checkLinks(urls: string[], userAgent: string, timeoutMs: number): Promise<LinkCheck[]> {
  const unique = [...new Set(urls)].slice(0, MAX_LINK_CHECKS);
  return Promise.all(unique.map((url) => checkOne(url, userAgent, timeoutMs)));
}

async function checkOne(url: string, userAgent: string, timeoutMs: number): Promise<LinkCheck> {
  let result = await fetchResource(url, { userAgent, timeoutMs, method: "HEAD" });
  if (result.statusCode === 405 || result.statusCode === 501) {
    result = await fetchResource(url, { userAgent, timeoutMs, maxBytes: 0 });
  }
  const status = result.statusCode;
  return { url, statusCode: status, ok: status !== undefined && status < 400 };
}
