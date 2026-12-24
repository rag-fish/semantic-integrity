import { loadHtml } from "./loadHtml.js";

/** Upper bound on linked stylesheets fetched per audit. */
export const MAX_STYLESHEETS = 5;

/**
 * Same-origin stylesheets linked from the page, in document order, at most
 * MAX_STYLESHEETS. Print-only sheets are skipped: they never hide anything
 * on screen. Cross-origin sheets (CDNs, frameworks) are skipped to bound
 * the work and to avoid fetching from hosts the operator did not target.
 */
export function stylesheetUrls(html: string, pageUrl: string): string[] {
  const $ = loadHtml(html);
  const origin = new URL(pageUrl).origin;
  const urls: string[] = [];
  $('link[rel~="stylesheet"][href]').each((_, el) => {
    if (($(el).attr("media") ?? "").trim().toLowerCase() === "print") return;
    try {
      const url = new URL($(el).attr("href") ?? "", pageUrl);
      if (url.origin === origin && !urls.includes(url.toString())) urls.push(url.toString());
    } catch {
      // An unparsable href is not a stylesheet we can fetch.
    }
  });
  return urls.slice(0, MAX_STYLESHEETS);
}
