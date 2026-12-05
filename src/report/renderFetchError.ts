import type { FetchError } from "../fetch/fetchErrors.js";

/** Statuses that usually mean bot protection or rate limiting, not an outage. */
const BLOCKED_STATUSES = new Set([401, 403, 429]);

/** True when the page fetch was probably refused by the site's edge, or never answered. */
export function looksBlocked(error: FetchError): boolean {
  if (error.kind === "timeout") return true;
  return error.kind === "http-status" && error.status !== undefined && BLOCKED_STATUSES.has(error.status);
}

/**
 * Actionable next steps after a blocked or unanswered page fetch. Every
 * option is one the site owner controls; none of them works around bot
 * protection.
 */
export function blockedGuidance(error: FetchError, pageUrl: string): string[] {
  if (!looksBlocked(error)) return [];
  const why =
    error.kind === "timeout"
      ? "The site did not answer in time: a slow origin, or bot protection holding the request" +
        " (--timeout raises the limit)."
      : `The site answered ${error.status}, which usually means bot protection or rate limiting, not an outage.`;
  return [why, ...ownerOptions(pageUrl)];
}

/** Guidance after a batch in which some pages were refused or timed out. */
export function batchBlockedGuidance(blocked: number): string[] {
  return [
    `${blocked} page(s) were refused (401/403/429), skipped after a 429, or timed out:` +
      " usually bot protection or rate limiting, not an outage.",
    ...ownerOptions("<page URL>"),
  ];
}

function ownerOptions(pageUrl: string): string[] {
  return [
    "semantic-integrity is meant for audits the site owner has authorized. To audit this page:",
    `  • a saved copy:    semantic-integrity --file saved.html --url ${pageUrl}`,
    `  • piped HTML:      curl -s ${pageUrl} | semantic-integrity --stdin --url ${pageUrl}`,
    "                     (run it from a network or with credentials your site already trusts)",
    "  • a staging or origin URL that is not behind the bot manager",
    "  • allowlist this runner (its IP, or a --user-agent you choose) in the site's bot management",
  ];
}
