import { validateUrl } from "./fetch/fetchPage.js";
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
 * Resources not supplied count as "not checked".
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
      url: new URL("/llms.txt", pageUrl).toString(),
      body: site.llmsTxt,
    },
    robotsTxt: resource(site.robotsTxt, "/robots.txt"),
    ucpProfile: resource(site.ucpProfile, "/.well-known/ucp"),
  };
}
