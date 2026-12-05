import { describe, expect, it } from "vitest";
import { FetchError, httpStatusError, timeoutError } from "../src/fetch/fetchErrors.js";
import { blockedGuidance, looksBlocked } from "../src/report/renderFetchError.js";

const PAGE = new URL("https://shop.example.com/p");

describe("blocked-page guidance", () => {
  it.each([
    ["401", httpStatusError(PAGE, 401, "Unauthorized")],
    ["403", httpStatusError(PAGE, 403, "Forbidden")],
    ["429", httpStatusError(PAGE, 429, "Too Many Requests")],
    ["timeout", timeoutError(PAGE, 15000)],
  ])("offers owner-controlled options after %s", (_label, error) => {
    expect(looksBlocked(error)).toBe(true);
    const text = blockedGuidance(error, PAGE.toString()).join("\n");
    expect(text).toContain("authorized");
    expect(text).toContain(`semantic-integrity --file saved.html --url ${PAGE}`);
    expect(text).toContain(`curl -s ${PAGE} | semantic-integrity --stdin --url ${PAGE}`);
    expect(text).toMatch(/staging or origin URL/);
    expect(text).toMatch(/allowlist this runner/);
    expect(text).not.toMatch(/headless|spoof|rotat|proxy|residential|captcha/i);
  });

  it.each([
    ["404", httpStatusError(PAGE, 404, "Not Found")],
    ["500", httpStatusError(PAGE, 500, "Server Error")],
    ["DNS", new FetchError("dns", "Could not resolve host")],
    ["too large", new FetchError("too-large", "too big")],
  ])("stays quiet after %s", (_label, error) => {
    expect(blockedGuidance(error, PAGE.toString())).toEqual([]);
  });
});
