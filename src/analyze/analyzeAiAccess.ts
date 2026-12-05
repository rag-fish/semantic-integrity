import { AI_AGENTS, type AiAgent } from "../data/aiAgents.js";
import { isAllowed, namesToken, parseRobotsTxt, rulesFor, type RobotsTxt } from "../parse/parseRobotsTxt.js";
import type { AgentAccess, AgentPurpose, AiAccessReport, FetchedResource, Finding } from "../types.js";

const CATEGORY = "ai-access" as const;

/** Agents that crawl on their own schedule (not user-triggered, not control tokens). */
const CRAWLER_PURPOSES: readonly AgentPurpose[] = ["training", "search", "dataset"];

/** Wording of the edge-block advisory (README "Authorized audits"). */
export const EDGE_BLOCK_ADVISORY =
  "robots.txt permits AI agents, but edge/bot protection may block them; verify AI crawler access in your WAF/bot manager.";
const MAX_TOKENS_LISTED = 5;

export interface AiAccessInput {
  robotsTxt: FetchedResource | undefined;
  pageUrl: string;
  llmsTxtPresent: boolean;
}

/**
 * AI access policy (non-scoring, ADR-0005).
 * Reports, per verified AI agent token, whether robots.txt lets it fetch the
 * page. Blocking AI agents is a legitimate choice, so a block is never a
 * defect; only contradictions in the site's own signals are flagged.
 */
export function analyzeAiAccess(input: AiAccessInput): AiAccessReport {
  if (input.robotsTxt === undefined) {
    return { robotsStatus: "not-checked", agents: [], findings: [] };
  }

  const status = robotsStatus(input.robotsTxt);
  const robots = status === "ok" ? parseRobotsTxt(input.robotsTxt.body ?? "") : null;
  const pagePath = pathOf(input.pageUrl);

  const agents = AI_AGENTS.map((agent) => evaluateAgent(agent, robots, status, pagePath));
  const findings = [
    ...statusFindings(status, input.robotsTxt.url),
    ...summaryFindings(agents),
    ...contradictionFindings(robots, status, input.llmsTxtPresent),
    ...unenforceableFindings(agents),
  ];
  return { robotsStatus: status, agents, findings };
}

/**
 * Non-scoring advisory for when this tool's own page fetch was refused
 * (403/429) although robots.txt lets AI agents fetch the page: the edge may
 * be refusing them too, which robots.txt cannot show. Null when robots.txt
 * was unreachable or blocks every AI agent (a consistent choice).
 */
export function edgeBlockAdvisory(report: AiAccessReport): string | null {
  if (report.robotsStatus !== "ok" && report.robotsStatus !== "not-found") return null;
  const permitted = report.agents.filter((agent) => agent.purpose !== "training-control" && agent.pageAllowed);
  if (permitted.length === 0) return null;
  const tokens = permitted.slice(0, MAX_TOKENS_LISTED).map((agent) => agent.token);
  const more = permitted.length > MAX_TOKENS_LISTED ? `, +${permitted.length - MAX_TOKENS_LISTED} more` : "";
  return `${EDGE_BLOCK_ADVISORY} (robots.txt allows this page to: ${tokens.join(", ")}${more})`;
}

function robotsStatus(resource: FetchedResource): AiAccessReport["robotsStatus"] {
  const code = resource.statusCode;
  if (code === undefined || code >= 500) return "unreachable";
  if (code >= 400) return "not-found";
  return "ok";
}

/** RFC 9309 §2.3.1: 4xx means no restrictions; 5xx/unreachable means complete disallow. */
function evaluateAgent(
  agent: AiAgent,
  robots: RobotsTxt | null,
  status: AiAccessReport["robotsStatus"],
  path: string,
): AgentAccess {
  const base = {
    token: agent.token,
    operator: agent.operator,
    purpose: agent.purpose,
    robotsCompliance: agent.robotsCompliance,
  };
  if (robots === null) {
    return { ...base, pageAllowed: status !== "unreachable", matchedGroup: "none" };
  }
  const { rules, matchedGroup } = resolveRules(agent, robots);
  return { ...base, pageAllowed: isAllowed(rules, path), matchedGroup };
}

/** Apply an operator-documented fallback (Applebot follows Googlebot) before "*". */
function resolveRules(agent: AiAgent, robots: RobotsTxt): ReturnType<typeof rulesFor> {
  const fallback = agent.fallbackToken;
  if (fallback !== undefined && !namesToken(robots, agent.token) && namesToken(robots, fallback)) {
    const matched = rulesFor(robots, fallback);
    return { rules: matched.rules, matchedGroup: `${fallback.toLowerCase()} (fallback)` };
  }
  return rulesFor(robots, agent.token);
}

function statusFindings(status: AiAccessReport["robotsStatus"], url: string): Finding[] {
  if (status === "not-found") {
    return [info("ai-access.robots.absent", "No robots.txt (4xx): all agents may fetch everything (RFC 9309)", url)];
  }
  if (status === "unreachable") {
    return [
      warn(
        "ai-access.robots.unreachable",
        "robots.txt returned 5xx or was unreachable: compliant crawlers must assume complete disallow (RFC 9309)",
        url,
      ),
    ];
  }
  return [];
}

/** One informational line per purpose, e.g. "training: 1 allowed, 2 blocked". */
function summaryFindings(agents: AgentAccess[]): Finding[] {
  const purposes = [...new Set(agents.map((a) => a.purpose))];
  return purposes.map((purpose) => {
    const group = agents.filter((a) => a.purpose === purpose);
    const blocked = group.filter((a) => !a.pageAllowed).map((a) => a.token);
    const allowedCount = group.length - blocked.length;
    const detail = blocked.length > 0 ? `blocked: ${blocked.join(", ")}` : undefined;
    return info(
      `ai-access.purpose.${purpose}`,
      `${purpose}: ${allowedCount} allowed, ${blocked.length} blocked for this page`,
      detail,
    );
  });
}

/** Publishing llms.txt while every AI crawler is barred from it is self-contradictory. */
function contradictionFindings(
  robots: RobotsTxt | null,
  status: AiAccessReport["robotsStatus"],
  llmsTxtPresent: boolean,
): Finding[] {
  if (!llmsTxtPresent || status === "not-found") return [];
  const crawlers = AI_AGENTS.filter((a) => CRAWLER_PURPOSES.includes(a.purpose));
  const allBlocked = crawlers.every((agent) =>
    robots === null ? true : !isAllowed(resolveRules(agent, robots).rules, "/llms.txt"),
  );
  if (!allBlocked) return [];
  return [
    warn(
      "ai-access.contradiction.llmstxt",
      "llms.txt is published, but robots.txt bars every verified AI crawler from fetching it",
      crawlers.map((a) => a.token).join(", "),
    ),
  ];
}

/** A disallow aimed at an agent whose operator says it may ignore robots.txt. */
function unenforceableFindings(agents: AgentAccess[]): Finding[] {
  const unenforced = agents.filter((a) => !a.pageAllowed && a.robotsCompliance === "may-ignore");
  if (unenforced.length === 0) return [];
  return [
    info(
      "ai-access.may-ignore",
      "Some blocked agents are user-triggered and their operators say robots.txt may not apply",
      unenforced.map((a) => a.token).join(", "),
    ),
  ];
}

function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return "/";
  }
}

function info(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "info", message, detail };
}
function warn(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "warn", message, detail };
}
