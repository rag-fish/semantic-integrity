/**
 * Readable page-fetch errors. Node's fetch rejects with a bare
 * `TypeError: fetch failed` and hides the reason in `cause.code`; this
 * module turns that into one of a few named failure kinds.
 */

export type FetchErrorKind =
  | "dns"
  | "connection-refused"
  | "connection-reset"
  | "tls"
  | "timeout"
  | "http-status"
  | "too-large"
  | "network";

export class FetchError extends Error {
  readonly kind: FetchErrorKind;
  /** HTTP status, for kind "http-status". */
  readonly status?: number;
  /** Non-scoring notes about the failure, e.g. the edge-block advisory. */
  readonly advisories: string[] = [];

  constructor(kind: FetchErrorKind, message: string, status?: number) {
    super(message);
    this.name = "FetchError";
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME"]);
const RESET_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
const TIMEOUT_CODES = new Set(["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ETIMEDOUT"]);
/** Node TLS/certificate error codes share these shapes. */
const TLS_CODE = /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|HOSTNAME_MISMATCH)/;

/** Classify anything fetch() threw for `url` into a FetchError. */
export function classifyFetchError(error: unknown, url: URL, timeoutMs: number): FetchError {
  if (error instanceof FetchError) return error;
  if (error instanceof Error && error.name === "AbortError") return timeoutError(url, timeoutMs);

  const code = causeCode(error);
  const host = url.host;
  if (code !== undefined && DNS_CODES.has(code)) {
    return new FetchError("dns", `Could not resolve host "${url.hostname}" (DNS lookup failed: ${code})`);
  }
  if (code === "ECONNREFUSED") return new FetchError("connection-refused", `Connection refused by ${host}`);
  if (code !== undefined && RESET_CODES.has(code)) {
    return new FetchError("connection-reset", `Connection to ${host} was reset (${code})`);
  }
  if (code !== undefined && TIMEOUT_CODES.has(code)) return timeoutError(url, timeoutMs);
  if (code !== undefined && TLS_CODE.test(code)) {
    return new FetchError("tls", `TLS/certificate error connecting to ${host}: ${code}`);
  }
  if (causeMessage(error) === "bad port") {
    return new FetchError("network", `Port ${url.port} is blocked by the Fetch standard ("bad port"); use another port`);
  }
  const reason = code ?? (error instanceof Error ? error.message : String(error));
  return new FetchError("network", `Network error fetching ${url.toString()}: ${reason}`);
}

/** 403 or 429: the site's edge refused this request (bot protection, rate limit). */
export function isEdgeRefusal(error: FetchError): boolean {
  return error.kind === "http-status" && (error.status === 403 || error.status === 429);
}

export function timeoutError(url: URL, timeoutMs: number): FetchError {
  return new FetchError("timeout", `Request to ${url.toString()} timed out after ${timeoutMs}ms`);
}

export function httpStatusError(url: URL, status: number, statusText: string): FetchError {
  const text = statusText ? ` ${statusText}` : "";
  return new FetchError("http-status", `HTTP ${status}${text} from ${url.toString()}; the page was not audited`, status);
}

export function tooLargeError(url: URL, maxBytes: number): FetchError {
  return new FetchError(
    "too-large",
    `Response from ${url.toString()} exceeds the ${formatBytes(maxBytes)} limit (raise it with --max-bytes)`,
  );
}

/**
 * The error code behind `fetch failed`: on `cause`, or on the first entry of
 * an AggregateError cause (Node tries several addresses per host).
 */
function causeCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? (error.cause as { code?: unknown; errors?: unknown[] } | undefined) : undefined;
  if (cause === undefined || cause === null) return undefined;
  if (typeof cause.code === "string") return cause.code;
  const first = Array.isArray(cause.errors) ? (cause.errors[0] as { code?: unknown } | undefined) : undefined;
  return typeof first?.code === "string" ? first.code : undefined;
}

function causeMessage(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error ? cause.message : undefined;
}

function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb} MB` : `${bytes} bytes`;
}
