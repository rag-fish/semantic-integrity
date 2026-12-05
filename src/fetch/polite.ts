/**
 * Polite-client helpers: a pause between auxiliary requests, and one retry
 * when a server answers 429 with a short Retry-After.
 */

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Default pause before each auxiliary request (robots.txt, llms.txt, stylesheets, links). */
export const DEFAULT_DELAY_MS = 250;

/**
 * Longest Retry-After honored. A server asking for a longer wait is not
 * retried early: that would be impolite. The request fails instead.
 */
export const MAX_RETRY_AFTER_MS = 10_000;

/** Waits `delayMs` before every auxiliary request. */
export type Pace = () => Promise<void>;

export function pacer(delayMs: number, sleep: Sleep): Pace {
  return () => (delayMs > 0 ? sleep(delayMs) : Promise.resolve());
}

/** An abort timer that can be stopped while waiting and restarted for a retry. */
export interface RequestTimer {
  signal: AbortSignal;
  stop(): void;
  restart(): void;
}

export function requestTimer(timeoutMs: number): RequestTimer {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    stop: () => clearTimeout(timer),
    restart: () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), timeoutMs);
    },
  };
}

/**
 * fetch() that honors a 429 Retry-After of up to MAX_RETRY_AFTER_MS once.
 * The timeout does not run during the wait; it restarts for the retry.
 */
export async function fetchHonoringRetryAfter(
  url: string | URL,
  init: RequestInit,
  timer: RequestTimer,
  sleep: Sleep,
): Promise<Response> {
  const response = await fetch(url, { ...init, signal: timer.signal });
  if (response.status !== 429) return response;
  const waitMs = retryAfterMs(response.headers.get("retry-after"));
  if (waitMs === null || waitMs > MAX_RETRY_AFTER_MS) return response;
  await response.body?.cancel();
  timer.stop();
  await sleep(waitMs);
  timer.restart();
  return fetch(url, { ...init, signal: timer.signal });
}

/** Retry-After as milliseconds: delta-seconds or an HTTP-date (RFC 9110 §10.2.3). */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | null {
  if (header === null) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // HTTP-dates always name a weekday or month; this keeps "-1" or "2026"
  // from being read as a year by Date.parse.
  if (!/[a-z]/i.test(value)) return null;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}
