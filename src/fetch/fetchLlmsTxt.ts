import type { LlmsTxtResult } from "../types.js";

/**
 * Probe the site origin for /llms.txt (an emerging convention for exposing
 * LLM-facing guidance). Absence is not an error; we report presence as a
 * boolean signal and never let a failed probe abort the main audit.
 */
export async function fetchLlmsTxt(
  pageUrl: URL,
  userAgent: string,
  timeoutMs: number,
): Promise<LlmsTxtResult> {
  const llmsUrl = new URL("/llms.txt", pageUrl.origin).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(llmsUrl, {
      method: "GET",
      headers: { "user-agent": userAgent },
      redirect: "follow",
      signal: controller.signal,
    });
    return { present: response.ok, url: llmsUrl, statusCode: response.status };
  } catch {
    // Network error / timeout: treat as "not present" rather than failing.
    return { present: false, url: llmsUrl };
  } finally {
    clearTimeout(timer);
  }
}
