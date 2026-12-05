import { describe, expect, it } from "vitest";
import { analyzeParity } from "../src/analyze/analyzeParity.js";
import { extractPrices, parseAmount } from "../src/parity/facts.js";
import { parsePage } from "../src/parse/parsePage.js";
import { loadFixture } from "./helpers.js";

/**
 * Patterns seen on real storefronts, reproduced with minimal synthetic
 * fixtures (tests/fixtures/realworld). No third-party HTML or text.
 */

const parity = (fixture: string) => analyzeParity({ parsed: parsePage(loadFixture(fixture)), llmsTxtNotes: [] });
const ids = (report: ReturnType<typeof parity>, prefix: string) =>
  report.findings.filter((f) => f.id.startsWith(prefix)).map((f) => f.id);
const prices = (text: string) => extractPrices(text).map((f) => (f.kind === "price" ? [f.amount, f.currency] : null));

describe("1. JPY and locale price normalization", () => {
  it.each([
    "¥299,200",
    "￥299,200",
    "299,200円",
    "２９９，２００円",
    "¥ 299,200（税込）",
    "￥２９９，２００（税込）",
    "税込 ¥299,200",
    "¥299,200 (tax incl.)",
    "JPY 299,200",
  ])("%s → 299200 JPY", (text) => {
    expect(prices(text)).toEqual([[299200, "JPY"]]);
  });

  it.each([
    ["78100.0", 78100],
    ["299200", 299200],
    ["78,100", 78100],
    ["７８，１００", 78100],
    ["299,200.00", 299200],
  ])("parseAmount(%s) = %s", (raw, amount) => {
    expect(parseAmount(raw)).toBe(amount);
  });

  it.each([
    ["€1,234.56", 1234.56, "EUR"],
    ["1.234,56 €", 1234.56, "EUR"],
    ["1 234,56 €", 1234.56, "EUR"],
    ["1 234,56 €", 1234.56, "EUR"],
    ["12,50 €", 12.5, "EUR"],
    ["EUR 1.850", 1850, "EUR"],
    ["$1,234.56", 1234.56, "USD"],
    ["US$ 1.234,56", 1234.56, "USD"],
    ["1,234.5 USD", 1234.5, "USD"],
  ])("%s → %s %s", (text, amount, currency) => {
    expect(prices(text)).toEqual([[amount, currency]]);
  });

  it("finds no contradiction between JSON-LD 299200.0, meta 299,200 and visible ￥２９９，２００（税込）", () => {
    const report = parity("realworld/jpy-fullwidth-price.html");
    expect(ids(report, "parity.contradiction")).toEqual([]);
    expect(ids(report, "parity.machine-only")).toEqual([]);
    expect(report.earned).toBe(report.possible);
  });
});
