import type { LinkCheck } from "../types.js";
import { fetchResource, type ResourceRequest } from "./fetchResource.js";
import type { Pace } from "./polite.js";

/** Upper bound on links probed per audit, to keep the run fast and polite. */
export const MAX_LINK_CHECKS = 10;

/**
 * Probe the reachability of up to MAX_LINK_CHECKS links, one at a time with
 * `pace` before each request. HEAD first; servers that reject HEAD (405/501)
 * get one GET that does not read the body.
 *
 * Security: these URLs come from the audited site, not the operator, so
 * links to loopback, private or link-local literal hosts are never probed.
 * Hostnames that resolve to such addresses via DNS are not caught here (see
 * docs/architecture.md, SSRF).
 */
export async function checkLinks(
  urls: string[],
  request: Pick<ResourceRequest, "userAgent" | "timeoutMs" | "sleep">,
  pace: Pace = async () => {},
): Promise<LinkCheck[]> {
  const unique = [...new Set(urls)].filter(isPublicLiteralHost).slice(0, MAX_LINK_CHECKS);
  const results: LinkCheck[] = [];
  for (const url of unique) results.push(await checkOne(url, request, pace));
  return results;
}

async function checkOne(
  url: string,
  request: Pick<ResourceRequest, "userAgent" | "timeoutMs" | "sleep">,
  pace: Pace,
): Promise<LinkCheck> {
  await pace();
  let result = await fetchResource(url, { ...request, method: "HEAD" });
  if (result.statusCode === 405 || result.statusCode === 501) {
    await pace();
    result = await fetchResource(url, { ...request, maxBytes: 0 });
  }
  const status = result.statusCode;
  return { url, statusCode: status, ok: status !== undefined && status < 400 };
}

const INTERNAL_HOST = [
  /^localhost$/i,
  /\.localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\./,
  /^\[(::1?|f[cd][0-9a-f]{2}:.*|fe80:.*)\]$/i,
];

function isPublicLiteralHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return !INTERNAL_HOST.some((pattern) => pattern.test(host));
  } catch {
    return false;
  }
}
