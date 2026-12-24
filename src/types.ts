/**
 * Shared domain types.
 *
 * Pipeline shape (see docs/domain-model.md):
 *   TargetUrl -> PageSnapshot -> ParsedPage -> AnalyzerReport[] -> LLMReadinessScore
 */

/** "critical" marks manipulation (e.g. prompt injection), the most serious verdict. */
export type Severity = "pass" | "warn" | "fail" | "info" | "critical";

/**
 * Scoring categories own a point budget. "ai-access" and "standards" are
 * non-scoring report sections (ADR-0005): their findings never touch the score.
 */
export type Category =
  | "metadata"
  | "structured-data"
  | "content"
  | "integrity"
  | "parity"
  | "ai-access"
  | "standards";

/** A single observation produced by an analyzer. */
export interface Finding {
  /** Stable machine-readable id, e.g. "metadata.canonical.missing". */
  id: string;
  category: Category;
  severity: Severity;
  /** One-line human-readable summary. */
  message: string;
  /** Optional supporting detail (value found, mismatch, etc). */
  detail?: string;
  /** True when the verdict rests on a heuristic rather than a spec rule. */
  heuristic?: boolean;
  /**
   * The machine layer a parity finding is about, e.g. "json-ld Offer" or
   * "css-hidden div.promo". `detail` then starts with "<layer>: ".
   */
  layer?: string;
}

/** Output of one analyzer: its findings plus the points it contributes. */
export interface AnalyzerReport {
  category: Category;
  findings: Finding[];
  /** Points earned, 0..possible. */
  earned: number;
  /** Maximum points this analyzer can contribute to the total. */
  possible: number;
}

export interface LlmsTxtResult {
  present: boolean;
  /**
   * False when the file was not looked for (offline audit without
   * --llms-txt). Absent means it was checked.
   */
  checked?: boolean;
  url: string;
  statusCode?: number;
  /** File body when present (size-capped at the fetch boundary). */
  body?: string;
}

/**
 * Outcome of fetching an auxiliary resource (robots.txt, a well-known file).
 * `statusCode` is absent when the request failed at the network level or
 * timed out.
 */
export interface FetchedResource {
  url: string;
  statusCode?: number;
  body?: string;
}

/** Reachability of one link listed in llms.txt. */
export interface LinkCheck {
  url: string;
  /** Absent on network error or timeout. */
  statusCode?: number;
  ok: boolean;
}

/** Raw fetched page plus side artifacts. Network-facing layer output. */
export interface PageSnapshot {
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  html: string;
  /** ISO-8601 timestamp of when the fetch completed. */
  fetchedAt: string;
  llmsTxt: LlmsTxtResult;
  /**
   * The fields below are optional so that callers of auditSnapshot() built
   * against 0.1 keep working; a missing field means "not checked".
   */
  llmsFullTxt?: FetchedResource;
  /** Bounded reachability probe of links listed in llms.txt. */
  llmsLinkChecks?: LinkCheck[];
  robotsTxt?: FetchedResource;
  /** UCP business profile probe at /.well-known/ucp (detection only). */
  ucpProfile?: FetchedResource;
  /** Same-origin linked stylesheets (at most 5), read for CSS-hidden detection. */
  stylesheets?: FetchedResource[];
  /**
   * True for HTML that was not fetched (--file, --stdin): site files that
   * were not supplied are "not checked (offline)", never "missing".
   */
  offline?: boolean;
}

export interface Heading {
  level: number;
  text: string;
}

/**
 * Heuristic assessment of whether the page is client-rendered (CSR/SPA).
 * This is a measurement-limitation signal, not a page defect: when true, the
 * static HTML we fetched likely lacks the real content, so scores should be
 * read with caution. It is surfaced as an advisory, never as a score penalty.
 */
export interface RenderingHint {
  likelyClientRendered: boolean;
  /** Human-readable reasons that fired, e.g. "empty #root", "__NEXT_DATA__". */
  signals: string[];
}

/**
 * Where a machine-facing, non-visible block came from (ADR-0004).
 * - hidden / offscreen / noscript / template: removed from the visible layer;
 * - css-hidden / sr-only: hidden by a simple CSS rule (heuristic, no cascade);
 *   removed from the visible layer. sr-only text serves screen-reader users,
 *   so it is never counted in the machine-only text ratio;
 * - comment / script-text / data-attribute: never rendered as text;
 * - custom-tag: AI-named custom element; may or may not be visible;
 * - aria-hidden: seen by sighted users, hidden from assistive tech. Scanned
 *   for manipulation only, never counted as machine-only text.
 */
export type HiddenBlockKind =
  | "hidden"
  | "offscreen"
  | "css-hidden"
  | "sr-only"
  | "noscript"
  | "template"
  | "comment"
  | "custom-tag"
  | "script-text"
  | "data-attribute"
  | "aria-hidden";

export interface HiddenBlock {
  kind: HiddenBlockKind;
  text: string;
  /**
   * What the injection scan reads, where it differs from `text`: the same text
   * with a TEXT_BREAK between block elements or JSON strings.
   */
  scanText?: string;
  /** Short locator for the report, e.g. "div#promo". */
  where: string;
  /**
   * Heuristic: a large hidden block that reads as data (numbers, tokens),
   * not prose. Excluded from claim extraction and the machine-only ratio;
   * still scanned for injection.
   */
  nonProse?: boolean;
  /**
   * Heuristic: navigation or shopping UI (menus, cart, dialogs, variant
   * pickers, every <template>). Excluded from the machine-only ratio; facts
   * in it are info at most; still scanned for injection.
   */
  uiChrome?: boolean;
}

export interface MetaTag {
  /** Lowercased name or property. */
  key: string;
  content: string;
}

export interface ScanOnlyBlock extends HiddenBlock {
  /**
   * Kept only because it contains Japanese. The English patterns skip it: they
   * assume prose, and UI strings such as "You are now chatting with AI" are not.
   */
  japaneseOnly?: boolean;
  /**
   * For a tab panel: its text with the hidden elements inside it, which have
   * blocks of their own and are not part of `text`. A phrase can be split over both.
   */
  wholeText?: string;
  /** For a tab panel: the texts of those hidden elements, as their own blocks are scanned. */
  nestedTexts?: string[];
}

/**
 * WebMCP signals visible in static HTML (W3C Web Machine Learning CG draft).
 * Detection only: tools registered by script cannot be seen without running it.
 */
export interface WebMcpSignals {
  /** `toolname` values on <form> (declarative explainer proposal, not in the spec). */
  declarativeToolForms: string[];
  /** <iframe allow="tools"> delegations (Permissions Policy feature in the spec). */
  toolsIframes: number;
  /** Heuristic: inline script text mentions modelContext.registerTool. */
  imperativeRegistrationText: boolean;
}

/** Normalized, network-free view of the page produced by the parser. */
export interface ParsedPage {
  title: string | null;
  metaDescription: string | null;
  canonicalUrl: string | null;
  /** Raw content of <meta name="robots">, if any. */
  robots: string | null;
  headings: Heading[];
  /** Collapsed visible text content of <body>, hidden elements excluded. */
  visibleText: string;
  /** Non-visible, machine-facing text blocks (heuristic; see ADR-0004). */
  /**
   * Heuristic: visible text of reference prices (struck-through, "was",
   * compare-at). Still part of visibleText; parity never treats them as the
   * current price.
   */
  referencePriceTexts: string[];
  hiddenBlocks: HiddenBlock[];
  /**
   * Comments and data-* values that do not pass the prose gate as written but
   * may be readable text in disguise (full-width, zero-width) or Japanese, and
   * hidden tab panels that no control points to (their text is in visibleText).
   * Scanned for injection only: never a layer, a claim or part of the ratio.
   */
  scanOnlyBlocks: ScanOnlyBlock[];
  /** Lowercased <meta> name/property → content (first occurrence wins). */
  meta: Record<string, string>;
  /** Later <meta> tags that give a name in `meta` another content. Scanned for injection only. */
  repeatedMeta: MetaTag[];
  /** Parsed JSON-LD blocks. Untyped until validated by analyzers. */
  jsonLd: unknown[];
  /** Heuristic: a visible FAQ-like structure was detected. */
  faqVisible: boolean;
  /** Heuristic: is this page likely client-rendered? */
  renderingHint: RenderingHint;
  webMcp: WebMcpSignals;
}

export type PageType = "product" | "article" | "docs" | "category" | "other";

/** Heuristic page classification (ADR-0006) and the signals that decided it. */
export interface PageTypeResult {
  type: PageType;
  signals: string[];
  heuristic: true;
}

export interface CategoryScore {
  category: Category;
  earned: number;
  possible: number;
}

/** Post-summation cap applied by the scorer when manipulation is found. */
export interface ScoreGate {
  reason: "injection";
  cap: number;
  /** Distinct ids of the findings that triggered the gate. */
  findingIds: string[];
}

/**
 * "FAIL" means the integrity gate fired (manipulation found). "PASS" means it
 * did not; it is not a statement about overall quality.
 */
export type Verdict = "PASS" | "FAIL";

export interface LLMReadinessScore {
  /** Rounded total, 0..100, after the integrity gate. */
  total: number;
  /** The total before the integrity gate. Equal to `total` when no gate fired. */
  uncappedTotal: number;
  gate: ScoreGate | null;
  byCategory: CategoryScore[];
}

/** robots.txt access verdict for one verified AI agent token. */
export interface AgentAccess {
  token: string;
  operator: string;
  purpose: AgentPurpose;
  /** What the operator documents about robots.txt compliance. */
  robotsCompliance: RobotsCompliance;
  /** Whether robots.txt allows this token to fetch the audited page. */
  pageAllowed: boolean;
  /** Which robots.txt group decided, e.g. "gptbot", "*", "googlebot (fallback)". */
  matchedGroup: string;
}

export type AgentPurpose = "training" | "search" | "user-triggered" | "dataset" | "training-control";

export type RobotsCompliance = "honored" | "may-ignore" | "not-stated" | "control-token";

/** Non-scoring report on robots.txt policy toward AI agents (ADR-0005). */
export interface AiAccessReport {
  /**
   * ok: parsed; not-found: 4xx (RFC 9309: no restrictions);
   * unreachable: 5xx/network error (RFC 9309: assume complete disallow);
   * not-checked: no robots.txt fetch was attempted.
   */
  robotsStatus: "ok" | "not-found" | "unreachable" | "not-checked";
  agents: AgentAccess[];
  findings: Finding[];
}

/**
 * Version of the JSON output shape (docs/json-output.md). Bump the major
 * version on breaking changes, the minor version on additions.
 */
export const SCHEMA_VERSION = "2.3.0";

/** One non-visible layer as summarized in the report (text omitted). */
export interface LayerSummary {
  kind: HiddenBlockKind;
  where: string;
  words: number;
  /** Present (true) when the prose gate set the block aside as data. */
  nonProse?: boolean;
  /** Present (true) for hidden navigation/shopping UI and <template> blocks. */
  uiChrome?: boolean;
}

export interface AuditResult {
  schemaVersion: typeof SCHEMA_VERSION;
  url: string;
  finalUrl: string;
  fetchedAt: string;
  /** Integrity gate outcome; "FAIL" when manipulation was found (ADR-0004 addendum). */
  verdict: Verdict;
  /** Heuristic page type; decides which type-specific checks apply (ADR-0006). */
  pageType: PageTypeResult;
  score: LLMReadinessScore;
  findings: Finding[];
  /**
   * Non-scoring notices about measurement limitations (e.g. the page looks
   * client-rendered, so the static-HTML audit may be incomplete). Advisories
   * never affect the score; they tell the reader how much to trust it.
   */
  advisories: string[];
  /** Representation Parity detail: the non-visible layers that were compared. */
  parity: { layers: LayerSummary[] };
  /** Non-scoring: robots.txt policy toward verified AI agents. */
  aiAccess: AiAccessReport;
  /** Non-scoring: llms.txt conformance and experimental standards (ADR-0005). */
  standards: Finding[];
}
