/**
 * robots.txt parser and matcher following RFC 9309
 * (https://www.rfc-editor.org/rfc/rfc9309.html).
 *
 * - user-agent lines that follow each other share one group;
 * - product tokens match case-insensitively; groups naming the same token merge;
 * - with no matching group, the "*" group applies; with neither, nothing is disallowed;
 * - the longest matching rule wins, and "allow" wins a tie;
 * - "*" matches any sequence and a trailing "$" anchors the end;
 * - /robots.txt itself is always allowed.
 *
 * Not implemented: percent-encoding normalization of paths and patterns.
 */

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsGroup {
  /** Lowercased product tokens; "*" for the catch-all group. */
  userAgents: string[];
  rules: RobotsRule[];
}

export interface RobotsTxt {
  groups: RobotsGroup[];
}

/** Rules that apply to a token, and which group they came from. */
export interface MatchedRules {
  rules: RobotsRule[];
  /** The token whose group matched, "*" for the fallback, or "none". */
  matchedGroup: string;
}

export function parseRobotsTxt(text: string): RobotsTxt {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasUserAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (key === "user-agent") {
      if (current === null || !lastWasUserAgent) {
        current = { userAgents: [], rules: [] };
        groups.push(current);
      }
      current.userAgents.push(value.toLowerCase());
      lastWasUserAgent = true;
      continue;
    }

    if (key === "allow" || key === "disallow") {
      // Rules before the first user-agent line belong to no group (RFC 9309 §2.2).
      // An empty pattern matches nothing, so it adds no rule.
      if (current !== null && value !== "") current.rules.push({ allow: key === "allow", pattern: value });
      lastWasUserAgent = false;
    }
    // Other records (sitemap, crawl-delay) neither start nor end a group (§2.2.4).
  }

  return { groups };
}

/** True if some group names this token explicitly (not via "*"). */
export function namesToken(robots: RobotsTxt, token: string): boolean {
  const wanted = token.toLowerCase();
  return robots.groups.some((group) => group.userAgents.includes(wanted));
}

/** Merge every group that names the token; fall back to "*" groups. */
export function rulesFor(robots: RobotsTxt, token: string): MatchedRules {
  const wanted = token.toLowerCase();
  const own = robots.groups.filter((group) => group.userAgents.includes(wanted));
  if (own.length > 0) return { rules: own.flatMap((g) => g.rules), matchedGroup: wanted };

  const star = robots.groups.filter((group) => group.userAgents.includes("*"));
  if (star.length > 0) return { rules: star.flatMap((g) => g.rules), matchedGroup: "*" };

  return { rules: [], matchedGroup: "none" };
}

/** Apply the longest-match rule (allow wins ties) to a URL path. */
export function isAllowed(rules: RobotsRule[], path: string): boolean {
  if (path === "/robots.txt") return true;

  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!patternMatches(rule.pattern, path)) continue;
    const longer = best === null || rule.pattern.length > best.pattern.length;
    const tieWonByAllow = best !== null && rule.pattern.length === best.pattern.length && rule.allow;
    if (longer || tieWonByAllow) best = rule;
  }
  return best === null || best.allow;
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const source = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}${anchored ? "$" : ""}`).test(path);
}
