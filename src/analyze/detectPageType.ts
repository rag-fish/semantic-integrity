import { flattenNodes, typesOf } from "../schema/jsonld.js";
import type { PageType, PageTypeResult, ParsedPage } from "../types.js";

/**
 * Heuristic page-type detection (ADR-0006).
 * Evidence is read in order of trust: the site's own JSON-LD @type, then
 * og:type, then URL path patterns. The first source that decides wins, and
 * the signals are returned so a reader can check the call.
 */

const ARTICLE_TYPES = ["article", "newsarticle", "blogposting", "report", "scholarlyarticle"];
const DOCS_TYPES = ["techarticle", "apireference"];
const CATEGORY_TYPES = ["collectionpage", "searchresultspage", "offercatalog"];

/** Three or more Product nodes on one page read as a listing, not a product page. */
const LISTING_PRODUCT_COUNT = 3;

const PATH_RULES: { type: PageType; pattern: RegExp }[] = [
  { type: "docs", pattern: /\/(docs?|documentation|api|reference|guides?|manual)(\/|$)/i },
  { type: "article", pattern: /\/(blog|news|articles?|posts?|stories)(\/|$)/i },
  { type: "category", pattern: /\/(category|categories|collections?|c|shop|catalog)(\/|$)/i },
  { type: "product", pattern: /\/(products?|p|item|dp)\/[^/]+/i },
];

export function detectPageType(parsed: ParsedPage, pageUrl: string): PageTypeResult {
  return fromJsonLd(parsed) ?? fromOpenGraph(parsed) ?? fromUrl(pageUrl) ?? result("other", ["no page-type signal"]);
}

function fromJsonLd(parsed: ParsedPage): PageTypeResult | null {
  const nodes = flattenNodes(parsed.jsonLd);
  const types = nodes.flatMap(typesOf);
  // A ProductGroup is one product with variants; its variant Products are not a listing.
  if (types.includes("productgroup")) return result("product", ["JSON-LD @type productgroup"]);
  const productCount = nodes.filter((node) => typesOf(node).includes("product") && node["isVariantOf"] === undefined).length;
  const found = (list: string[]) => types.find((t) => list.includes(t));

  if (productCount >= LISTING_PRODUCT_COUNT) return result("category", [`JSON-LD: ${productCount} Product nodes`]);
  const category = found(CATEGORY_TYPES);
  if (category) return result("category", [`JSON-LD @type ${category}`]);
  if (productCount > 0) return result("product", ["JSON-LD @type product"]);
  const docs = found(DOCS_TYPES);
  if (docs) return result("docs", [`JSON-LD @type ${docs}`]);
  const article = found(ARTICLE_TYPES);
  if (article) return result("article", [`JSON-LD @type ${article}`]);
  if (types.includes("itemlist")) return result("category", ["JSON-LD @type itemlist"]);
  return null;
}

function fromOpenGraph(parsed: ParsedPage): PageTypeResult | null {
  const ogType = parsed.meta["og:type"]?.toLowerCase();
  if (ogType === "product" || ogType === "product.item") return result("product", [`og:type ${ogType}`]);
  if (ogType === "article") return result("article", ["og:type article"]);
  return null;
}

function fromUrl(pageUrl: string): PageTypeResult | null {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  // docs.example.com is as strong a docs signal as /docs/.
  if (/^docs?\./i.test(url.hostname)) return result("docs", ["docs subdomain"]);
  const rule = PATH_RULES.find(({ pattern }) => pattern.test(url.pathname));
  return rule ? result(rule.type, [`URL path ${url.pathname}`]) : null;
}

function result(type: PageType, signals: string[]): PageTypeResult {
  return { type, signals, heuristic: true };
}
