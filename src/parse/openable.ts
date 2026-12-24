import type { DomElement } from "./dom.js";
import { isTabPanel, labelledElements, panelsWithTab, targetIds } from "./tabPanels.js";

/**
 * Hidden content that people can open (heuristic, ADR-0007 exception 3).
 * Forgeable on purpose: a page can add a control that does nothing. Flagging
 * every example quoted in a tab or an FAQ would be worse.
 */

export interface OpenableInput {
  /** Elements of <body> in document order. */
  elements: DomElement[];
  isHidden: (el: DomElement) => boolean;
  /** Hidden, but screen readers read it. */
  isReadAloud: (el: DomElement) => boolean;
  /** Never drawn, whatever a control does. */
  isNeverDrawn: (el: DomElement) => boolean;
}

const TARGET_LISTS = ["aria-controls", "popovertarget", "commandfor"];
const TARGET_FRAGMENTS = ["data-target", "data-bs-target"];

/** Hidden elements that a control or a tab opens. */
export function findOpenable({ elements, isHidden, isReadAloud, isNeverDrawn }: OpenableInput): Set<DomElement> {
  const labelled = labelledElements(elements, (el) => isHidden(el) && !isReadAloud(el));
  const isClosed = (el: DomElement) => isNeverDrawn(el) || isHidden(el);
  const panelTargets = new Set(elements.flatMap(targetIds));
  const hasControl = (el: DomElement) => panelTargets.has(el.attribs["id"] ?? "");

  // Panels follow addendum H of ADR-0004. Which of them have a tab depends on the
  // hidden elements around them, and what those contain on the panels: two rounds settle ordinary nesting.
  let panels = new Set(elements.filter((el) => isTabPanel(el) && hasControl(el)));
  let opened = openedByControls(elements, labelled, isClosed, isNeverDrawn, panels);
  const unreachable = new Set<unknown>();
  for (const el of elements) {
    if (unreachable.has(el.parent) || isNeverDrawn(el) || (isHidden(el) && !isTabPanel(el) && !opened.has(el))) unreachable.add(el);
  }
  const withTab = panelsWithTab(elements, { isHidden, isReadAloud, hasControl, isCollected: (el) => unreachable.has(el) });
  panels = new Set([...panels, ...withTab]);
  opened = openedByControls(elements, labelled, isClosed, isNeverDrawn, panels);
  return new Set([...opened, ...panels]);
}

/**
 * Elements named by a control that people can reach. A control inside a closed
 * element counts once that element is open, so accordions may nest.
 */
function openedByControls(
  elements: DomElement[],
  labelled: ReadonlySet<unknown>,
  isClosed: (el: DomElement) => boolean,
  isNeverDrawn: (el: DomElement) => boolean,
  panels: ReadonlySet<DomElement>,
): Set<DomElement> {
  /** The nearest closed element around each element, itself included; undefined when there is none. */
  const regionOf = new Map<unknown, DomElement | undefined>();
  const controlsIn = new Map<DomElement | undefined, DomElement[]>();
  const regionsIn = new Map<DomElement | undefined, DomElement[]>();
  const byId = new Map<string, DomElement[]>();
  for (const el of elements) {
    const outer = regionOf.get(el.parent);
    const closed = isClosed(el);
    regionOf.set(el, closed ? el : outer);
    if (closed) {
      append(regionsIn, outer, el);
      if (el.attribs["id"] && !isNeverDrawn(el) && !isTabPanel(el)) append(byId, el.attribs["id"], el);
    }
    if (labelled.has(el) && controlTargets(el).length > 0) append(controlsIn, closed ? el : outer, el);
  }

  const opened = new Set<DomElement>();
  const reached = new Set<DomElement | undefined>();
  const queue: (DomElement | undefined)[] = [undefined];
  const reach = (region: DomElement) => {
    const isOpen = opened.has(region) || panels.has(region);
    if (isOpen && reached.has(regionOf.get(region.parent))) queue.push(region);
  };
  for (let next = 0; next < queue.length; next += 1) {
    const region = queue[next];
    if (reached.has(region)) continue;
    reached.add(region);
    for (const control of controlsIn.get(region) ?? []) {
      for (const id of controlTargets(control)) {
        for (const target of byId.get(id) ?? []) {
          opened.add(target);
          reach(target);
        }
        // Each id is opened once.
        byId.delete(id);
      }
    }
    for (const inner of regionsIn.get(region) ?? []) reach(inner);
  }
  // An open element inside a closed one still cannot be seen.
  return new Set([...opened].filter((el) => reached.has(el)));
}

function controlTargets(el: DomElement): string[] {
  const ids = TARGET_LISTS.flatMap((name) => (el.attribs[name] ?? "").split(/\s+/));
  const fragments = TARGET_FRAGMENTS.map((name) => /^#(\S+)$/.exec(el.attribs[name] ?? "")?.[1] ?? "");
  return [...ids, ...fragments].filter(Boolean);
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const known = map.get(key);
  if (known === undefined) map.set(key, [value]);
  else known.push(value);
}
