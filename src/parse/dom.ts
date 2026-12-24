import type * as cheerio from "cheerio";
import { TEXT_BREAK } from "../text/readings.js";

/**
 * DOM access that stays linear in page size and never recurses (SECURITY.md:
 * resource exhaustion). cheerio's descendant queries, `.text()`, `.after()` and
 * `.remove()` are quadratic, or overflow the stack, on very wide or deeply
 * nested pages. Filtering the list from `allElements` keeps document order
 * without cheerio's sort.
 */

type Document = ReturnType<cheerio.CheerioAPI["root"]>[number];
type ChildNode = Document["children"][number];
export type DomElement = Extract<ChildNode, { attribs: unknown }>;
type ParentNode = Document | DomElement;
export type DomNode = Document | ChildNode;

/**
 * Elements that break a line when rendered. cheerio's .text() concatenates
 * adjacent elements with no whitespace ("€290</p><p>In stock" → "€290In stock"),
 * which hides word boundaries from every text heuristic downstream.
 */
export const BLOCK_ELEMENTS =
  "p, div, li, dt, dd, h1, h2, h3, h4, h5, h6, td, th, tr, br, section, article, aside, header, footer, nav, main, summary, details, blockquote, figcaption, button, label, option";

/** The same elements for the injection scan, where a <br> inside a phrase is a space, not a break. */
export const BREAKING_TAGS = new Set(BLOCK_ELEMENTS.split(", ").filter((tag) => tag !== "br"));

/** Every element in document order, including the contents of <template>. */
export function allElements($: cheerio.CheerioAPI): cheerio.Cheerio<DomElement> {
  const root = $.root()[0];
  return $(root === undefined ? [] : descendants(root, true));
}

/** Elements inside <html> or <body> in document order; <template> contents are not part of the page. */
export function elementsInside($: cheerio.CheerioAPI, tag: "html" | "body"): DomElement[] {
  const container = allElements($).filter(tag)[0];
  return container === undefined ? [] : descendants(container, false);
}

function descendants(root: ParentNode, intoTemplates: boolean): DomElement[] {
  const found: DomElement[] = [];
  const stack: DomNode[] = [];
  pushReversed(stack, root.children);
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (isElement(node)) found.push(node);
    // A template's only child is a Document node that holds its contents.
    else if (!isParent(node) || !intoTemplates) continue;
    pushReversed(stack, node.children);
  }
  return found;
}

/** Text of a node and its descendants, as written. */
export function rawText(root: DomNode): string {
  const parts: string[] = [];
  const stack: DomNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (isParent(node)) pushReversed(stack, node.children);
    else if (node.type === "text") parts.push(node.data);
  }
  return parts.join("");
}

/**
 * Read the whole document's text once and return a lookup for the text of any
 * node in it, with whitespace collapsed. Build a new one after changing the DOM.
 */
export function indexText($: cheerio.CheerioAPI): (node: DomNode | undefined) => string {
  const ranges = new Map<DomNode, { start: number; end: number }>();
  const parts: string[] = [];
  let length = 0;
  let endsWithSpace = false;
  const stack: (DomNode | { closes: { end: number } })[] = [...$.root().toArray()];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if ("closes" in node) {
      node.closes.end = length;
    } else if (isParent(node)) {
      const range = { start: length, end: length };
      ranges.set(node, range);
      stack.push({ closes: range });
      pushReversed(stack, node.children);
    } else if (node.type === "text") {
      let text = node.data.replace(/\s+/g, " ");
      if (endsWithSpace && text.startsWith(" ")) text = text.slice(1);
      if (text === "") continue;
      parts.push(text);
      length += text.length;
      endsWithSpace = text.endsWith(" ");
    }
  }
  const all = parts.join("");
  return (node) => {
    const range = node === undefined ? undefined : ranges.get(node);
    return range === undefined ? "" : all.slice(range.start, range.end).trim();
  };
}

/**
 * Like indexText for the nodes below `root`, but as written and with a
 * TEXT_BREAK around every block element, for the injection scan. Elements that
 * `isLeftOut` accepts keep their breaks but not their contents. `read` can
 * change the data of a text node.
 */
export function indexTextWithBreaks(
  root: DomNode | undefined,
  isLeftOut: (el: DomElement) => boolean = () => false,
  read: (data: string, parent: unknown) => string = (data) => data,
): (node: DomNode | undefined) => string {
  const ranges = new Map<DomNode, { start: number; end: number }>();
  const parts: string[] = [];
  let length = 0;
  const add = (text: string) => {
    parts.push(text);
    length += text.length;
  };
  const stack: (DomNode | { closes: { end: number }; edge: string })[] = root === undefined ? [] : [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if ("closes" in node) {
      add(node.edge);
      node.closes.end = length;
    } else if (isParent(node)) {
      const edge = !isElement(node) ? "" : node.tagName === "br" ? " " : BREAKING_TAGS.has(node.tagName) ? TEXT_BREAK : "";
      const range = { start: length, end: length };
      ranges.set(node, range);
      add(edge);
      stack.push({ closes: range, edge });
      if (!isElement(node) || !isLeftOut(node)) pushReversed(stack, node.children);
    } else if (node.type === "text") {
      add(read(node.data, node.parent));
    }
  }
  const all = parts.join("");
  return (node) => {
    const range = node === undefined ? undefined : ranges.get(node);
    return range === undefined ? "" : all.slice(range.start, range.end);
  };
}

/** True if anything below the node is nested more than `limit` levels deep. */
export function isDeeperThan(root: ParentNode, limit: number): boolean {
  const stack: { node: DomNode; depth: number }[] = [{ node: root, depth: 0 }];
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    if (entry.depth > limit) return true;
    if (!isParent(entry.node)) continue;
    for (const node of entry.node.children) stack.push({ node, depth: entry.depth + 1 });
  }
  return false;
}

/**
 * Replace a <template>'s inner Document with that document's children. cheerio's
 * renderer does the same on first use, but overflows the stack on wide contents.
 */
export function unwrapTemplate(template: DomElement): void {
  template.children = template.children.flatMap((child) => ((child as DomNode).type === "root" ? (child as ParentNode).children : [child]));
}

/** Insert a space after each element. */
export function addSpaceAfter($: cheerio.CheerioAPI, elements: Iterable<DomElement>): void {
  const space = $.parseHTML(" ")[0] as ChildNode;
  const targets = new Set<DomNode>(elements);
  for (const parent of parentsOf(targets)) {
    setChildren(parent, parent.children.flatMap((child) => (targets.has(child) ? [child, space.cloneNode()] : [child])));
  }
}

export function removeElements(elements: Iterable<DomElement>): void {
  const targets = new Set<DomNode>(elements);
  for (const parent of parentsOf(targets)) {
    setChildren(parent, parent.children.filter((child) => !targets.has(child)));
  }
}

function parentsOf(nodes: Iterable<DomNode>): Set<ParentNode> {
  const parents = new Set<ParentNode>();
  for (const { parent } of nodes) if (parent !== null) parents.add(parent as ParentNode);
  return parents;
}

function setChildren(parent: ParentNode, children: ChildNode[]): void {
  parent.children = children;
  children.forEach((child, index) => {
    child.parent = parent;
    child.prev = children[index - 1] ?? null;
    child.next = children[index + 1] ?? null;
  });
}

/**
 * "Does this element or an ancestor pass `test`?" Each element is tested at
 * most once, so `test` must give the same answer for the life of the lookup.
 */
export function selfOrAncestor(test: (el: DomElement) => boolean): (el: DomElement) => boolean {
  const known = new Map<DomElement, boolean>();
  return (el) => {
    const path: DomElement[] = [];
    let result = false;
    for (let node: DomNode | null = el; node !== null && isElement(node); node = node.parent) {
      const answer = known.get(node);
      if (answer !== undefined) {
        result = answer;
        break;
      }
      path.push(node);
      if (test(node)) {
        result = true;
        break;
      }
    }
    for (const node of path) known.set(node, result);
    return result;
  };
}

/**
 * Limits how many nested elements are accepted along one ancestor chain. Call
 * it in document order; it returns false once `limit` ancestors were accepted.
 */
export function nestingLimit(limit: number): (el: DomElement) => boolean {
  const counts = new Map<DomNode, number>();
  return (el) => {
    const path: DomNode[] = [];
    let count = 0;
    for (let node: DomNode | null = el.parent; node !== null; node = node.parent) {
      const known = counts.get(node);
      if (known !== undefined) {
        count = known;
        break;
      }
      path.push(node);
    }
    for (const node of path) counts.set(node, count);
    const accepted = count < limit;
    counts.set(el, accepted ? count + 1 : count);
    return accepted;
  };
}

function pushReversed(stack: unknown[], children: readonly ChildNode[]): void {
  for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
}

export function isElement(node: DomNode): node is DomElement {
  return "attribs" in node;
}

export function isParent(node: DomNode): node is ParentNode {
  return "children" in node;
}
