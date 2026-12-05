import type { AgentPurpose, RobotsCompliance } from "../types.js";

/**
 * AI agent robots.txt tokens confirmed from each operator's own documentation
 * on 2026-12-05. See docs/standards-landscape.md for quotes and sources.
 * Add a token here only with a primary source.
 */
export interface AiAgent {
  token: string;
  operator: string;
  purpose: AgentPurpose;
  robotsCompliance: RobotsCompliance;
  /** Token whose rules apply when this one is not named (operator-documented). */
  fallbackToken?: string;
  source: string;
}

const OPENAI = "https://developers.openai.com/api/docs/bots";
const ANTHROPIC =
  "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler";
const GOOGLE = "https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers";
const PERPLEXITY = "https://docs.perplexity.ai/guides/bots";
const APPLE = "https://support.apple.com/en-us/119829";
const COMMON_CRAWL = "https://commoncrawl.org/ccbot";
const META = "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers";

export const AI_AGENTS: readonly AiAgent[] = [
  { token: "GPTBot", operator: "OpenAI", purpose: "training", robotsCompliance: "not-stated", source: OPENAI },
  { token: "OAI-SearchBot", operator: "OpenAI", purpose: "search", robotsCompliance: "not-stated", source: OPENAI },
  { token: "ChatGPT-User", operator: "OpenAI", purpose: "user-triggered", robotsCompliance: "may-ignore", source: OPENAI },
  { token: "ClaudeBot", operator: "Anthropic", purpose: "training", robotsCompliance: "honored", source: ANTHROPIC },
  { token: "Claude-SearchBot", operator: "Anthropic", purpose: "search", robotsCompliance: "honored", source: ANTHROPIC },
  { token: "Claude-User", operator: "Anthropic", purpose: "user-triggered", robotsCompliance: "honored", source: ANTHROPIC },
  { token: "Google-Extended", operator: "Google", purpose: "training-control", robotsCompliance: "control-token", source: GOOGLE },
  { token: "PerplexityBot", operator: "Perplexity", purpose: "search", robotsCompliance: "not-stated", source: PERPLEXITY },
  { token: "Perplexity-User", operator: "Perplexity", purpose: "user-triggered", robotsCompliance: "may-ignore", source: PERPLEXITY },
  {
    token: "Applebot",
    operator: "Apple",
    purpose: "search",
    robotsCompliance: "honored",
    fallbackToken: "Googlebot",
    source: APPLE,
  },
  { token: "Applebot-Extended", operator: "Apple", purpose: "training-control", robotsCompliance: "control-token", source: APPLE },
  { token: "CCBot", operator: "Common Crawl", purpose: "dataset", robotsCompliance: "not-stated", source: COMMON_CRAWL },
  { token: "meta-externalagent", operator: "Meta", purpose: "training", robotsCompliance: "not-stated", source: META },
  { token: "meta-webindexer", operator: "Meta", purpose: "search", robotsCompliance: "not-stated", source: META },
  { token: "meta-externalfetcher", operator: "Meta", purpose: "user-triggered", robotsCompliance: "may-ignore", source: META },
];
