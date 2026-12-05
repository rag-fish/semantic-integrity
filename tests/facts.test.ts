import { describe, expect, it } from "vitest";
import {
  extractAvailability,
  extractDates,
  extractPrices,
  extractQuantities,
  normalizeAvailability,
  parseAmount,
} from "../src/parity/facts.js";

const prices = (text: string) => extractPrices(text).map((f) => (f.kind === "price" ? [f.amount, f.currency] : null));
const values = (facts: { kind: string }[]) => facts.map((f) => ("value" in f ? f.value : null));

describe("parseAmount", () => {
  it.each([
    ["1850", 1850],
    ["1,850.00", 1850],
    ["1.850,00", 1850],
    ["1 850", 1850],
    ["19,99", 19.99],
    ["19.99", 19.99],
    ["1,850", 1850],
  ])("parses %s", (raw, expected) => {
    expect(parseAmount(raw)).toBe(expected);
  });
});

describe("extractPrices (heuristic)", () => {
  it("reads currency before and after the amount", () => {
    expect(prices("Now €290.00, was 1 850,00 € or USD 99 or 1850 EUR")).toEqual([
      [290, "EUR"],
      [1850, "EUR"],
      [99, "USD"],
      [1850, "EUR"],
    ]);
  });

  it("maps symbols to ISO codes", () => {
    expect(prices("$19.99 £5 ¥1200 US$7")).toEqual([
      [19.99, "USD"],
      [5, "GBP"],
      [1200, "JPY"],
      [7, "USD"],
    ]);
  });

  it("ignores bare numbers and measurements", () => {
    expect(prices("32cm wide, 1.1kg, model 2026")).toEqual([]);
  });
});

describe("extractAvailability (heuristic)", () => {
  it("never reads 'not in stock' as in stock", () => {
    expect(values(extractAvailability("Not in stock."))).toEqual(["out-of-stock"]);
  });

  it("recognizes in-stock, sold-out and pre-order phrases", () => {
    expect(values(extractAvailability("In stock. Colour B sold out. Pre-order colour C."))).toEqual([
      "out-of-stock",
      "in-stock",
      "preorder",
    ]);
  });

  it("maps schema.org and Open Graph values", () => {
    expect(normalizeAvailability("https://schema.org/InStock")).toBe("in-stock");
    expect(normalizeAvailability("oos")).toBe("out-of-stock");
    expect(normalizeAvailability("PreOrder")).toBe("preorder");
    expect(normalizeAvailability("something")).toBeNull();
  });
});

describe("extractDates (heuristic)", () => {
  it("normalizes ISO and English dates", () => {
    expect(values(extractDates("2026-03-05, March 5, 2026, 5 Mar 2026, Sept 9th, 2026"))).toEqual([
      "2026-03-05",
      "2026-03-05",
      "2026-09-09",
      "2026-03-05",
    ]);
  });

  it("rejects impossible dates", () => {
    expect(extractDates("2026-13-40")).toEqual([]);
  });
});

describe("extractQuantities (heuristic)", () => {
  it("normalizes spacing, decimal commas and plural units", () => {
    expect(values(extractQuantities("32 cm, 1,1 kg, 40%, 1000 hours, 5 years, 45 litres"))).toEqual([
      "32cm",
      "1.1kg",
      "40%",
      "1000hour",
      "5year",
      "45l",
    ]);
  });

  it("skips ambiguous units", () => {
    expect(extractQuantities("5 in stock, 3 m away")).toEqual([]);
  });
});
