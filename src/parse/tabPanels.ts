import type { DomElement } from "./dom.js";

/**
 * Which hidden tab panels can people open? (heuristic, ADR-0004 addendum H)
 * Every pass is linear in page size, because the page is hostile input.
 */

/** Text a person can see: not only whitespace, zero-width or other invisible characters. */
const VISIBLE_TEXT = /[^\s\p{Default_Ignorable_Code_Point}]/u;
const NOT_TEXT = new Set(["script", "style", "template", "noscript"]);
/** Elements that work as a tab without the role, when a panel names them in aria-labelledby. */
const BUTTON_TAGS = new Set(["button", "a", "label"]);
const PICTURE_TAGS = new Set(["img", "svg"]);

export function isTabPanel(el: DomElement): boolean {
  return el.attribs["role"] === "tabpanel";
}

/** Ids a link or button points to: aria-controls, data-target, data-bs-target, or the fragment of a link. */
export function targetIds(el: DomElement): string[] {
  const ids = (el.attribs["aria-controls"] ?? "").split(/\s+/).filter(Boolean);
  for (const name of ["href", "data-target", "data-bs-target"]) {
    const target = el.attribs[name] ?? "";
    const hash = target.indexOf("#");
    if (hash === -1 || hash === target.length - 1) continue;
    const fragment = target.slice(hash + 1);
    ids.push(fragment, decodeFragment(fragment));
  }
  return ids;
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

export interface PanelTests {
  /** Hidden from sighted people by itself, not by an ancestor. */
  isHidden: (el: DomElement) => boolean;
  /** Hidden, but screen readers read it: it can name a tab drawn as an icon. */
  isReadAloud: (el: DomElement) => boolean;
  /** Some control names the element's id. */
  hasControl: (el: DomElement) => boolean;
  /** Already a hidden block, or inside one. */
  isCollected: (el: DomElement) => boolean;
}

/** Tabs and panels below one element, without those inside a nested panel or hidden element. */
interface Count {
  tabs: number;
  panels: number;
}

/**
 * Panels of widgets wired in script (Docusaurus, for example, writes no ids or
 * aria-controls). A panel has a tab when the nearest element around it that
 * contains tabs has at least one for every panel. Panels with a control are not
 * counted, nor are tabs that point to a panel. A tab with another target, or a
 * missing one, is counted: tabs may link to themselves or name the element
 * around all panels, and scripts often add the ids.
 */
export function panelsWithTab(inBody: DomElement[], { isHidden, isReadAloud, hasControl, isCollected }: PanelTests): Set<DomElement> {
  const hidden = new Set(inBody.filter((el) => isHidden(el) || (el.tagName === "dialog" && el.attribs["open"] === undefined)));
  /** Inside a panel or hidden element, a tab says nothing about the panels outside it. */
  const isBoundary = (el: DomElement) => isTabPanel(el) || hidden.has(el);
  const panelIds = new Set(inBody.filter(isTabPanel).map((el) => el.attribs["id"]));
  const panelNames = new Set(inBody.filter(isTabPanel).flatMap((el) => (el.attribs["aria-labelledby"] ?? "").split(/\s+/).filter(Boolean)));
  const isTabElement = (el: DomElement) =>
    el.attribs["role"] === "tab" || (BUTTON_TAGS.has(el.tagName) && panelNames.has(el.attribs["id"] ?? ""));
  /** Elements that point to a panel, or contain a link or button that does. */
  const pointing = new Set<unknown>();
  const labelled = labelledElements(inBody, (el) => hidden.has(el) && !isReadAloud(el));
  const counts = new Map<unknown, Count>();
  // Backwards: children are counted before their parent.
  for (let index = inBody.length - 1; index >= 0; index -= 1) {
    const el = inBody[index];
    if (el === undefined) continue;
    if (pointing.has(el) || targetIds(el).some((id) => panelIds.has(id))) pointing.add(el).add(el.parent);
    const inside = counts.get(el) ?? { tabs: 0, panels: 0 };
    const isTab = isTabElement(el) && labelled.has(el) && !pointing.has(el);
    const isOpenPanel = isTabPanel(el) && !hasControl(el) && !isCollected(el);
    const tabs = isBoundary(el) ? 0 : inside.tabs + (isTab ? 1 : 0);
    const panels = isBoundary(el) ? (isOpenPanel ? 1 : 0) : inside.panels;
    if (tabs === 0 && panels === 0) continue;
    const around = counts.get(el.parent);
    if (around === undefined) counts.set(el.parent, { tabs, panels });
    else {
      around.tabs += tabs;
      around.panels += panels;
    }
  }

  const withTab = new Set<DomElement>();
  /** For the children of an element: the nearest widget, unless nobody can open the panel they are in. */
  const widgets = new Map<unknown, Count | undefined>();
  const unreachable = new Set<unknown>();
  // Forwards: an outer panel is decided before the ones inside it.
  for (const el of inBody) {
    const outer = widgets.has(el.parent) ? widgets.get(el.parent) : counts.get(el.parent);
    if (unreachable.has(el.parent)) unreachable.add(el);
    else if (isTabPanel(el)) {
      if (outer !== undefined && outer.tabs > 0 && outer.tabs >= outer.panels) withTab.add(el);
      else if (hidden.has(el) && !hasControl(el)) unreachable.add(el);
    }
    const inside = counts.get(el);
    widgets.set(el, inside !== undefined && inside.tabs > 0 ? inside : isBoundary(el) ? undefined : outer);
  }
  return withTab;
}

/** Elements with something to see or hear in them; what is inside an `isUnseen` element does not label those around it. */
export function labelledElements(inBody: DomElement[], isUnseen: (el: DomElement) => boolean): Set<unknown> {
  const labelled = new Set<unknown>();
  // Backwards: children before their parent.
  for (let index = inBody.length - 1; index >= 0; index -= 1) {
    const el = inBody[index];
    if (el === undefined) continue;
    if (!labelled.has(el) && hasOwnLabel(el)) labelled.add(el);
    if (labelled.has(el) && !isUnseen(el) && !NOT_TEXT.has(el.tagName)) labelled.add(el.parent);
  }
  return labelled;
}

/** The element itself has visible text, a picture or an accessible name (an icon drawn by CSS often has only that). */
function hasOwnLabel(el: DomElement): boolean {
  if (PICTURE_TAGS.has(el.tagName)) return true;
  const names = ["aria-label", "aria-labelledby", "title", ...(el.tagName === "input" ? ["value"] : [])];
  if (names.some((name) => VISIBLE_TEXT.test(el.attribs[name] ?? ""))) return true;
  return el.children.some((node) => node.type === "text" && VISIBLE_TEXT.test(node.data));
}
