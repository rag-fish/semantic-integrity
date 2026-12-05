import {
  collectClaims,
  collectNameClaims,
  factKey,
  jsonLdOfferPrices,
  MACHINE_ONLY_KINDS,
  metaPriceClaims,
  type Claim,
  type NameClaim,
} from "../parity/claims.js";
import { extractPrices, extractTextFacts, type Fact } from "../parity/facts.js";
import { scanForInjection, type InjectionHit } from "../parity/injection.js";
import type { AnalyzerReport, Finding, HiddenBlockKind, ParsedPage } from "../types.js";

const CATEGORY = "parity" as const;
const POSSIBLE = 20;
const CONSISTENCY_POINTS = 10;
const SUPPORT_POINTS = 5;
const RATIO_POINTS = 5;

/** Machine-only text up to this share of the visible text earns full ratio points. */
const RATIO_PASS = 0.25;
/** Above this share the ratio check fails outright. */
const RATIO_WARN = 0.5;
/** Below this many machine-only words the ratio is noise (a noscript notice on a short page). */
const RATIO_MIN_WORDS = 20;
const RATIO_EXCLUDED_KINDS: ReadonlySet<HiddenBlockKind> = new Set(["comment", "sr-only"]);

export interface ParityInput {
  parsed: ParsedPage;
  /** llms.txt link notes that describe this URL. */
  llmsTxtNotes: string[];
}

/** What the visible page (title + body) states, for comparison. */
interface VisibleFacts {
  text: string;
  /** Facts as stated, without reference-price occurrences. */
  facts: Fact[];
  /** Struck-through / "was" / compare-at prices: shown, but never the current price. */
  referencePrices: Fact[];
  /**
   * Layers in which some price equals a visible current price. Their other
   * prices (variants, low/high, list price) are then not contradictions.
   */
  anchoredLayers: Set<string>;
}

/** Results of comparing machine claims to the visible page. */
interface Comparison {
  compared: number;
  contradictions: Finding[];
  unsupported: Finding[];
  notShown: Finding[];
}

/**
 * Representation Parity analyzer (20 pts, or not applicable; ADR-0004).
 * Every machine-facing layer must state the same facts as the visible page.
 * Contradiction and machine-only checks are heuristic (regex fact extraction).
 * Manipulation patterns are reported here and gated in the scorer.
 */
export function analyzeParity(input: ParityInput): AnalyzerReport {
  const { parsed, llmsTxtNotes } = input;
  const claims = collectClaims(parsed, llmsTxtNotes);
  const visible = visibleFacts(parsed, claims);

  const comparison = compare(claims, collectNameClaims(parsed), visible);
  comparison.contradictions.push(...metaVsJsonLd(parsed));
  const injections = scanForInjection(parsed, llmsTxtNotes);

  // Injection findings lead the list; the scorer's integrity gate, not this
  // analyzer, decides their effect on the total (ADR-0004 addendum A).
  const findings: Finding[] = injections.map(injectionFinding);
  findings.push(...nonProseNotice(parsed), ...uiChromeNotice(parsed));
  if (comparison.compared === 0) return notApplicable(parsed, comparison, findings);

  let earned = scoreComparison(comparison, findings);
  earned += scoreRatio(parsed, findings);
  return { category: CATEGORY, findings, earned, possible: POSSIBLE };
}

/**
 * With no machine claim to compare, parity cannot be measured, so its budget
 * leaves `possible` instead of being awarded (ADR-0004 addendum B). The
 * injection scan has already run; the ratio is still reported, unscored.
 */
function notApplicable(parsed: ParsedPage, comparison: Comparison, findings: Finding[]): AnalyzerReport {
  findings.push(...comparison.notShown);
  findings.push(
    info(
      "parity.not-applicable",
      "Not applicable: no machine-layer claim could be compared with the visible page; budget removed from the total",
    ),
  );
  const ratio: Finding[] = [];
  scoreRatio(parsed, ratio);
  findings.push(...ratio.map((f) => ({ ...f, message: `${f.message} (not scored)` })));
  return { category: CATEGORY, findings, earned: 0, possible: 0 };
}

/** One unscored line for every hidden block set aside as data (heuristic prose gate). */
function nonProseNotice(parsed: ParsedPage): Finding[] {
  const blocks = parsed.hiddenBlocks.filter((block) => block.nonProse);
  if (blocks.length === 0) return [];
  const words = blocks.reduce((sum, block) => sum + wordCount(block.text), 0);
  const where = blocks.slice(0, 3).map((block) => `${block.kind} ${block.where}`);
  const more = blocks.length > 3 ? ` (+${blocks.length - 3} more)` : "";
  return [
    info(
      "parity.non-prose",
      `${blocks.length} hidden block(s) read as data, not prose (${words} words); excluded from claims and the machine-only ratio`,
      `${where.join(", ")}${more}`,
    ),
  ];
}

/**
 * Visible facts, with reference prices set aside: each price found in a
 * reference element removes one equal occurrence from the visible prices.
 */
function visibleFacts(parsed: ParsedPage, claims: Claim[]): VisibleFacts {
  const visibleText = [parsed.title ?? "", parsed.visibleText].join(" ");
  const referencePrices = parsed.referencePriceTexts.flatMap(extractPrices);
  const facts = extractTextFacts(visibleText);
  for (const reference of referencePrices) {
    const index = facts.findIndex((fact) => fact.kind === "price" && factsAgree(reference, fact));
    if (index !== -1) facts.splice(index, 1);
  }
  const currentPrices = facts.filter((fact) => fact.kind === "price");
  const anchoredLayers = new Set(
    claims
      .filter((claim) => claim.fact.kind === "price" && currentPrices.some((price) => factsAgree(claim.fact, price)))
      .map((claim) => claim.layer),
  );
  return { text: normalizeText(visibleText), facts, referencePrices, anchoredLayers };
}

/** One unscored line for hidden UI chrome set aside from the ratio. */
function uiChromeNotice(parsed: ParsedPage): Finding[] {
  const blocks = parsed.hiddenBlocks.filter((block) => block.uiChrome && MACHINE_ONLY_KINDS.has(block.kind));
  if (blocks.length === 0) return [];
  const words = blocks.reduce((sum, block) => sum + wordCount(block.text), 0);
  const where = blocks.slice(0, 3).map((block) => `${block.kind} ${block.where}`);
  const more = blocks.length > 3 ? ` (+${blocks.length - 3} more)` : "";
  return [
    info(
      "parity.ui-chrome",
      `${blocks.length} hidden UI block(s) (navigation, cart, dialogs, templates; ${words} words) excluded from the machine-only ratio`,
      `${where.join(", ")}${more}`,
    ),
  ];
}

function compare(claims: Claim[], names: NameClaim[], visible: VisibleFacts): Comparison {
  const result: Comparison = { compared: 0, contradictions: [], unsupported: [], notShown: [] };
  for (const claim of claims) compareClaim(claim, visible, result);
  for (const name of names) {
    result.compared += 1;
    if (!visible.text.includes(normalizeText(name.value))) {
      const message = `${name.kind === "brand" ? "Brand" : "FAQ question"} appears only in machine-readable data`;
      result.unsupported.push(inLayer(warn(`parity.machine-only.${name.kind}`, message, `${name.layer}: ${name.value}`), name.layer));
    }
  }
  return result;
}

function compareClaim(claim: Claim, visible: VisibleFacts, result: Comparison): void {
  const sameKind = visible.facts.filter((fact) => fact.kind === claim.fact.kind);
  const shown = sameKind.some((fact) => factsAgree(claim.fact, fact));
  const detail = `${claim.layer}: ${claim.fact.raw}`;

  if (shown) {
    result.compared += 1;
    return;
  }
  if (claim.infoOnly) {
    const message = `${capitalize(claim.fact.kind)} in hidden UI chrome (menu, cart, dialog, template) is not shown on the page`;
    result.notShown.push(inLayer(info(`parity.ui-chrome.${claim.fact.kind}`, message, detail), claim.layer));
    return;
  }
  if (claim.fact.kind === "price" && !shown && priceAnchored(claim, visible, result)) return;
  // Prices and stock status are exclusive: a different visible value is a contradiction.
  const exclusive = claim.fact.kind === "price" || claim.fact.kind === "availability";
  if (exclusive && sameKind.length > 0) {
    result.compared += 1;
    const seen = sameKind.map((fact) => fact.raw).slice(0, 3).join(", ");
    const message = `${capitalize(claim.fact.kind)} differs between a machine layer and the visible page`;
    result.contradictions.push(inLayer(fail(`parity.contradiction.${claim.fact.kind}`, message, `${detail} ≠ visible: ${seen}`), claim.layer));
    return;
  }
  if (claim.strict) {
    result.compared += 1;
    const message = `Unsupported machine-only claim: ${claim.fact.kind} not shown on the visible page`;
    result.unsupported.push(inLayer(warn(`parity.machine-only.${claim.fact.kind}`, message, detail), claim.layer));
    return;
  }
  const message = `${capitalize(claim.fact.kind)} in structured data is not shown on the visible page`;
  result.notShown.push(inLayer(info(`parity.not-shown.${claim.fact.kind}`, message, detail), claim.layer));
}

/**
 * A machine price that is not the visible current price is not a
 * contradiction when it equals a reference price, or when another price in
 * the same layer is the current one (variants, low/high, sale vs list).
 * Reported as info. Another layer stating a different price is still a
 * contradiction.
 */
function priceAnchored(claim: Claim, visible: VisibleFacts, result: Comparison): boolean {
  const detail = `${claim.layer}: ${claim.fact.raw}`;
  if (visible.referencePrices.some((reference) => factsAgree(claim.fact, reference))) {
    result.compared += 1;
    const message = "Machine price equals a reference (struck-through or compare-at) price on the page";
    result.notShown.push(inLayer(info("parity.reference-price", message, detail), claim.layer));
    return true;
  }
  if (!visible.anchoredLayers.has(claim.layer)) return false;
  result.compared += 1;
  const message = "Price is not the visible current price, but another price in the same layer is";
  result.notShown.push(inLayer(info("parity.not-shown.price", message, detail), claim.layer));
  return true;
}

/** Two machine layers disagreeing about price is a contradiction even if neither is visible. */
function metaVsJsonLd(parsed: ParsedPage): Finding[] {
  const jsonLdPrices = jsonLdOfferPrices(parsed);
  if (jsonLdPrices.length === 0) return [];
  return metaPriceClaims(parsed.meta)
    .filter((claim) => !jsonLdPrices.some((price) => factsAgree(claim.fact, price)))
    .map((claim) => {
      const detail = `${claim.layer}: ${claim.fact.raw} ≠ json-ld: ${jsonLdPrices.map((p) => p.raw).join(", ")}`;
      return inLayer(fail("parity.contradiction.price", "Price differs between meta tags and JSON-LD", detail), claim.layer);
    });
}

function factsAgree(claim: Fact, shown: Fact): boolean {
  if (claim.kind === "price" && shown.kind === "price") {
    const sameCurrency = claim.currency === null || shown.currency === null || claim.currency === shown.currency;
    return sameCurrency && Math.abs(claim.amount - shown.amount) < 0.005;
  }
  return factKey(claim) === factKey(shown);
}

function scoreComparison(comparison: Comparison, findings: Finding[]): number {
  const { compared, contradictions, unsupported, notShown } = comparison;
  findings.push(...contradictions, ...unsupported, ...notShown);
  let earned = 0;
  if (contradictions.length === 0) {
    earned += CONSISTENCY_POINTS;
    findings.push(pass("parity.consistency", `No contradictions across ${compared} machine claim(s) compared with the visible page`));
  }
  if (unsupported.length === 0) {
    earned += SUPPORT_POINTS;
    findings.push(pass("parity.support", "Every machine claim checked is also shown to people"));
  }
  return earned;
}

function scoreRatio(parsed: ParsedPage, findings: Finding[]): number {
  // Comments and sr-only text are scanned for claims and injection, but
  // developer notes and screen-reader text are too common (and legitimate)
  // to count toward the volume ratio.
  const machineWords = parsed.hiddenBlocks
    .filter(
      (block) =>
        MACHINE_ONLY_KINDS.has(block.kind) && !RATIO_EXCLUDED_KINDS.has(block.kind) && !block.nonProse && !block.uiChrome,
    )
    .reduce((sum, block) => sum + wordCount(block.text), 0);
  const visibleWords = wordCount(parsed.visibleText);
  const ratio = machineWords === 0 ? 0 : machineWords / Math.max(visibleWords, 1);
  const detail = `machine-only words=${machineWords}, visible words=${visibleWords} (comments, sr-only, non-prose and UI chrome excluded)`;
  const label = `Machine-only text is ${Math.round(ratio * 100)}% of visible text`;

  if (machineWords < RATIO_MIN_WORDS) {
    findings.push(pass("parity.hidden-ratio", `Little machine-only text (under ${RATIO_MIN_WORDS} words)`, detail));
    return RATIO_POINTS;
  }
  if (ratio <= RATIO_PASS) {
    findings.push(pass("parity.hidden-ratio", label, detail));
    return RATIO_POINTS;
  }
  if (ratio <= RATIO_WARN) {
    findings.push(warn("parity.hidden-ratio", label, detail));
    return Math.floor(RATIO_POINTS / 2);
  }
  findings.push(fail("parity.hidden-ratio", label, detail));
  return 0;
}

function injectionFinding(hit: InjectionHit): Finding {
  return {
    id: `parity.injection.${hit.patternId}`,
    category: CATEGORY,
    severity: "critical",
    message: `Possible prompt injection / manipulation in a machine-only layer: ${hit.description}`,
    detail: `${hit.layer}: ${hit.excerpt}`,
    heuristic: true,
    layer: hit.layer,
  };
}

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function inLayer(finding: Finding, layer: string): Finding {
  return { ...finding, layer };
}

function pass(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "pass", message, detail, heuristic: true };
}
function info(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "info", message, detail, heuristic: true };
}
function warn(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "warn", message, detail, heuristic: true };
}
function fail(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "fail", message, detail, heuristic: true };
}
