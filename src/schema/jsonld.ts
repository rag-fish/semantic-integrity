/**
 * JSON-LD utilities.
 *
 * schema.org JSON-LD is loosely typed in the wild: @type may be a string or an
 * array, nodes may be nested under @graph, and a script block may contain a
 * single object or an array. These helpers normalize that variance so analyzers
 * can work with a flat list of nodes.
 */

/** A JSON-LD node is any plain object with a string-keyed shape. */
export type JsonLdNode = Record<string, unknown>;

function isObject(value: unknown): value is JsonLdNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Flatten parsed JSON-LD blocks into a single list of nodes.
 * Expands top-level arrays and @graph containers one level deep, which covers
 * the overwhelming majority of real-world pages without recursing blindly.
 */
export function flattenNodes(blocks: unknown[]): JsonLdNode[] {
  const nodes: JsonLdNode[] = [];
  for (const block of blocks) {
    if (Array.isArray(block)) {
      for (const item of block) {
        if (isObject(item)) nodes.push(item);
      }
      continue;
    }
    if (!isObject(block)) continue;
    nodes.push(block);
    const graph = block["@graph"];
    if (Array.isArray(graph)) {
      for (const item of graph) {
        if (isObject(item)) nodes.push(item);
      }
    }
  }
  return nodes;
}

/** Read @type as a normalized lowercase string array. */
export function typesOf(node: JsonLdNode): string[] {
  const raw = node["@type"];
  if (typeof raw === "string") return [raw.toLowerCase()];
  if (Array.isArray(raw)) {
    return raw.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase());
  }
  return [];
}

/** True if the node declares the given schema.org type (case-insensitive). */
export function hasType(node: JsonLdNode, target: string): boolean {
  return typesOf(node).includes(target.toLowerCase());
}

/** First node matching the given type, or undefined. */
export function findByType(nodes: JsonLdNode[], target: string): JsonLdNode | undefined {
  return nodes.find((node) => hasType(node, target));
}

/**
 * The page's main product: a ProductGroup with its variants (nested under
 * hasVariant, or top-level Products that declare isVariantOf), otherwise
 * the first Product. Variant pages are the common shape of fashion and
 * electronics storefronts.
 */
export interface PrimaryProduct {
  node: JsonLdNode;
  variants: JsonLdNode[];
}

export function primaryProduct(nodes: JsonLdNode[]): PrimaryProduct | null {
  const group = findByType(nodes, "ProductGroup");
  if (group !== undefined) {
    const nested = asNodeArray(group["hasVariant"]);
    const linked = nodes.filter((node) => hasType(node, "Product") && node["isVariantOf"] !== undefined);
    return { node: group, variants: [...nested, ...linked] };
  }
  const product = findByType(nodes, "Product");
  return product === undefined ? null : { node: product, variants: [] };
}

/** Offers of the product and of every variant. */
export function productOffers(product: PrimaryProduct): JsonLdNode[] {
  return [product.node, ...product.variants].flatMap((node) => asNodeArray(node["offers"]));
}

/** A property of the product, falling back to the first variant that has it (brand, description). */
export function productProperty(product: PrimaryProduct, key: string): unknown {
  return product.node[key] ?? product.variants.find((variant) => variant[key] !== undefined)?.[key];
}

function asNodeArray(value: unknown): JsonLdNode[] {
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? value : [value]).filter(isObject);
}
