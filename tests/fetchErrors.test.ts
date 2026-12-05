import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPage } from "../src/fetch/fetchPage.js";
import { FetchError, type FetchErrorKind } from "../src/fetch/fetchErrors.js";

const PAGE = new URL("https://shop.example.com/p");

afterEach(() => vi.unstubAllGlobals());

/** Node's fetch rejects with TypeError("fetch failed") and the reason in `cause`. */
function failWithCause(cause: unknown) {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("fetch failed", { cause });
  });
}

function withCode(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

async function failure(options = {}): Promise<FetchError> {
  try {
    await fetchPage(PAGE, options);
  } catch (error) {
    if (error instanceof FetchError) return error;
    throw error;
  }
  throw new Error("expected fetchPage to fail");
}

describe("page fetch errors name their cause", () => {
  it.each<[string, unknown, FetchErrorKind, RegExp]>([
    ["DNS", withCode("ENOTFOUND"), "dns", /Could not resolve host "shop.example.com" \(DNS lookup failed: ENOTFOUND\)/],
    ["DNS (temporary)", withCode("EAI_AGAIN"), "dns", /DNS lookup failed: EAI_AGAIN/],
    ["refused", withCode("ECONNREFUSED"), "connection-refused", /Connection refused by shop.example.com/],
    [
      "refused on every address",
      new AggregateError([withCode("ECONNREFUSED"), withCode("ECONNREFUSED")]),
      "connection-refused",
      /Connection refused/,
    ],
    ["reset", withCode("ECONNRESET"), "connection-reset", /was reset \(ECONNRESET\)/],
    ["TLS expired", withCode("CERT_HAS_EXPIRED"), "tls", /TLS\/certificate error .*CERT_HAS_EXPIRED/],
    ["TLS hostname", withCode("ERR_TLS_CERT_ALTNAME_INVALID"), "tls", /ERR_TLS_CERT_ALTNAME_INVALID/],
    ["TLS self-signed", withCode("DEPTH_ZERO_SELF_SIGNED_CERT"), "tls", /DEPTH_ZERO_SELF_SIGNED_CERT/],
    ["connect timeout", withCode("UND_ERR_CONNECT_TIMEOUT"), "timeout", /timed out after 15000ms/],
    ["unknown", withCode("EWHATEVER"), "network", /Network error fetching .*: EWHATEVER/],
    ["blocked port", new Error("bad port"), "network", /Port {0,1}\S* is blocked by the Fetch standard/],
  ])("%s", async (_label, cause, kind, message) => {
    failWithCause(cause);
    const error = await failure();
    expect(error.kind).toBe(kind);
    expect(error.message).toMatch(message);
    expect(error.message).not.toBe("fetch failed");
  });

  it("reports an abort as a timeout with the configured limit", async () => {
    vi.stubGlobal("fetch", (_url: URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
    );
    const error = await failure({ timeoutMs: 10 });
    expect(error).toMatchObject({ kind: "timeout", message: "Request to https://shop.example.com/p timed out after 10ms" });
  });

  it("refuses to audit an HTTP error page", async () => {
    vi.stubGlobal("fetch", async () => new Response("<h1>Not here</h1>", { status: 404, statusText: "Not Found" }));
    const error = await failure();
    expect(error).toMatchObject({ kind: "http-status" });
    expect(error.message).toBe("HTTP 404 Not Found from https://shop.example.com/p; the page was not audited");
  });
});

describe("page size limit", () => {
  it("rejects a declared Content-Length over the limit without reading the body", async () => {
    // highWaterMark 0: pull runs only when the body is actually read.
    const body = new ReadableStream(
      {
        pull: () => {
          throw new Error("body must not be read");
        },
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-length": String(6 * 1024 * 1024) } }));
    const error = await failure();
    expect(error.kind).toBe("too-large");
    expect(error.message).toMatch(/exceeds the 5 MB limit \(raise it with --max-bytes\)/);
  });

  it("aborts a streamed body as soon as it passes the limit", async () => {
    let chunksServed = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksServed += 1;
        controller.enqueue(new Uint8Array(400));
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal("fetch", async () => new Response(body));
    const error = await failure({ maxBytes: 1000 });
    expect(error.kind).toBe("too-large");
    expect(error.message).toMatch(/exceeds the 1000 bytes limit/);
    expect(cancelled).toBe(true);
    expect(chunksServed).toBeLessThanOrEqual(4);
  });

  it("accepts a body exactly at the limit", async () => {
    vi.stubGlobal("fetch", async (url: string | URL) =>
      url.toString() === PAGE.toString() ? new Response("x".repeat(1000)) : Promise.reject(new TypeError("fetch failed")),
    );
    const snapshot = await fetchPage(PAGE, { maxBytes: 1000, delayMs: 0 });
    expect(snapshot.html).toHaveLength(1000);
  });
});
