import { validateUrl } from "./fetch/fetchPage.js";
import { loadHtml } from "./parse/loadHtml.js";
import type { FetchedResource, PageSnapshot } from "./types.js";

/** Site-level files supplied on the command line (bodies), shared by every page of a batch. */
export interface LocalSiteFiles {
  llmsTxt?: string;
  robotsTxt?: string;
  ucpProfile?: string;
}

/**
 * A PageSnapshot for HTML that was not fetched (a file or stdin): the same
 * input a live audit produces, with site resources taken from `site`.
 * Resources not supplied are "not checked (offline)": no points, no warning.
 */
export function localSnapshot(html: string, url: string, site: LocalSiteFiles): PageSnapshot {
  const pageUrl = validateUrl(url);
  const resource = (body: string | undefined, sitePath: string): FetchedResource | undefined =>
    body === undefined ? undefined : { url: new URL(sitePath, pageUrl).toString(), statusCode: 200, body };
  return {
    requestedUrl: pageUrl.toString(),
    finalUrl: pageUrl.toString(),
    statusCode: 200,
    html,
    fetchedAt: new Date().toISOString(),
    llmsTxt: {
      present: site.llmsTxt !== undefined,
      ...(site.llmsTxt === undefined ? { checked: false } : {}),
      url: new URL("/llms.txt", pageUrl).toString(),
      body: site.llmsTxt,
    },
    robotsTxt: resource(site.robotsTxt, "/robots.txt"),
    ucpProfile: resource(site.ucpProfile, "/.well-known/ucp"),
    offline: true,
  };
}

/** Where the URL of a local page came from: --url, a --base-url mapping, its canonical, or the default. */
export type UrlSource = "url" | "base-url" | "canonical" | "default";

export interface LocalPageUrl {
  url: string;
  source: UrlSource;
}

/**
 * The page's own absolute http(s) <link rel="canonical">, normalized, or
 * null. A relative canonical names a path but no origin, so it is ignored.
 */
export function canonicalUrl(html: string): string | null {
  const canonical = loadHtml(html)('link[rel~="canonical"]').attr("href")?.trim();
  if (!canonical || !/^https?:\/\//i.test(canonical)) return null;
  try {
    return validateUrl(canonical).toString();
  } catch {
    return null;
  }
}

/**
 * The URL to audit local HTML as: the operator's (--url or a --base-url
 * mapping) if given, else the page's canonical URL, else `fallback`.
 * Page-type and URL heuristics read this URL, so a saved product page keeps
 * its /products/… path instead of http://localhost/<file>.
 */
export function localPageUrl(html: string, given: LocalPageUrl | undefined, fallback: string): LocalPageUrl {
  if (given !== undefined) return given;
  const canonical = canonicalUrl(html);
  return canonical === null ? { url: fallback, source: "default" } : { url: canonical, source: "canonical" };
}

/** The advisory that tells the reader which URL the heuristics used. */
export function pageUrlAdvisory(pageUrl: LocalPageUrl): string | null {
  if (pageUrl.source === "canonical") {
    return `Offline audit: page URL taken from <link rel="canonical"> (${pageUrl.url}); pass --url to override.`;
  }
  if (pageUrl.source === "default") {
    return `Offline audit: no --url and no absolute canonical URL, so URL-based heuristics used ${pageUrl.url}.`;
  }
  return null;
}
