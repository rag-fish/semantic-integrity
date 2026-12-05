import type { FetchedResource } from "../types.js";
import { fetchHonoringRetryAfter, realSleep, requestTimer, type Sleep } from "./polite.js";

/** RFC 9309 §2.5 asks parsers to read at least 500 KiB; we use that as the cap. */
export const DEFAULT_MAX_BYTES = 512 * 1024;

export interface ResourceRequest {
  userAgent: string;
  timeoutMs: number;
  method?: "GET" | "HEAD";
  /** Bytes of body to keep; 0 skips reading the body. */
  maxBytes?: number;
  /** Waits out a 429 Retry-After; replaced in tests. */
  sleep?: Sleep;
}

/**
 * Fetch an auxiliary resource without ever throwing. A network error or
 * timeout comes back as a result with no statusCode, so one failed probe can
 * never abort the audit.
 */
export async function fetchResource(url: string, request: ResourceRequest): Promise<FetchedResource> {
  const timer = requestTimer(request.timeoutMs);
  try {
    const init: RequestInit = {
      method: request.method ?? "GET",
      headers: { "user-agent": request.userAgent },
      redirect: "follow",
    };
    const response = await fetchHonoringRetryAfter(url, init, timer, request.sleep ?? realSleep);
    const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;
    const body = maxBytes > 0 && request.method !== "HEAD" ? await readLimited(response, maxBytes) : undefined;
    if (body === undefined) await response.body?.cancel();
    return { url, statusCode: response.status, body };
  } catch {
    return { url };
  } finally {
    timer.stop();
  }
}

/** Read at most maxBytes of the body, then cancel the stream. */
async function readLimited(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (received < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
  }
  await reader.cancel();
  const bytes = Buffer.concat(chunks).subarray(0, maxBytes);
  return new TextDecoder("utf-8").decode(bytes);
}
