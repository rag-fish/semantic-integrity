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

  it("finds nothing in VTO / SVG-path-like data (live product page case)", () => {
    expect(extractQuantities("23.4709L 29.3391V 42mP 18.0012H 7.5532l 3.2V 12mp 0.4471v")).toEqual([]);
  });

  it("rejects values with more than 3 decimal places", () => {
    expect(extractQuantities("The bottle holds 1.2345 kg of water, about 0.5000 litres.")).toEqual([]);
    expect(values(extractQuantities("The bag weighs 1.125 kg when empty."))).toEqual(["1.125kg"]);
  });

  it("accepts L and V only as a separate token in prose", () => {
    expect(values(extractQuantities("This bottle holds 2 L and the charger outputs 5 V."))).toEqual(["2l", "5v"]);
    expect(extractQuantities("This bottle holds 2L and the charger outputs 5V.")).toEqual([]);
    expect(extractQuantities("2 L 3 V 4 L 5 V 6 L 7 V")).toEqual([]);
  });

  it("accepts a glued unit unless a neighboring token is glued too (data run)", () => {
    expect(values(extractQuantities("The camera has a 12mp sensor and weighs 180g."))).toEqual(["12mp", "180g"]);
    expect(extractQuantities("12mp 48mp 180g 3.2kg 7mm 9cm")).toEqual([]);
    expect(values(extractQuantities("12 mp 48 mp"))).toEqual(["12mp", "48mp"]);
  });

  it("rejects lowercase-to-uppercase unit spellings except mAh and kW", () => {
    expect(extractQuantities("Sensor: 42mP, 12gB.")).toEqual([]);
    expect(values(extractQuantities("A 5000mAh battery, 2 kW motor, 48 MP camera and 3.2GHz chip."))).toEqual([
      "5000mah",
      "2kw",
      "48mp",
      "3.2ghz",
    ]);
  });
});
