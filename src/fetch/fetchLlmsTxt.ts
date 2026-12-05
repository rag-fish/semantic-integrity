import type { LlmsTxtResult } from "../types.js";
import { fetchResource } from "./fetchResource.js";

/**
 * Probe the site origin for /llms.txt (https://llmstxt.org/). Absence is not
 * an error; a failed probe is reported as "not present" and never aborts the
 * audit. Only the root file is probed: the spec also allows subpath files
 * (e.g. /docs/llms.txt), which this tool does not discover.
 */
export async function fetchLlmsTxt(
  pageUrl: URL,
  userAgent: string,
  timeoutMs: number,
): Promise<LlmsTxtResult> {
  const llmsUrl = new URL("/llms.txt", pageUrl.origin).toString();
  const result = await fetchResource(llmsUrl, { userAgent, timeoutMs });
  const present = result.statusCode !== undefined && result.statusCode >= 200 && result.statusCode < 300;
  return {
    present,
    url: llmsUrl,
    statusCode: result.statusCode,
    body: present ? result.body : undefined,
  };
}
