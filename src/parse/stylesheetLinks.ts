import { canApply } from "./cssCascade.js";
import { allElements, elementsInside, type DomElement } from "./dom.js";
import { loadHtml } from "./loadHtml.js";

/** Upper bound on linked stylesheets fetched per audit. */
export const MAX_STYLESHEETS = 5;

/**
 * Same-origin stylesheets linked from the page, at most MAX_STYLESHEETS:
 * those that browsers load in document order, then the rest. Print-only sheets
 * are skipped: they never hide anything on screen. Cross-origin sheets (CDNs, frameworks) are skipped to bound
 * the work and to avoid fetching from hosts the operator did not target.
 */
export function stylesheetUrls(html: string, pageUrl: string): string[] {
  const $ = loadHtml(html);
  const origin = new URL(pageUrl).origin;
  const elements = elementsInside($, "html");
  const onPage = new Set(elements);
  const base = baseUrlOf(elements, pageUrl);
  const urls: string[] = [];
  const resolve = urlResolver(base);
  const links = allElements($).toArray().filter(isSheetLink).filter((el) => (el.attribs["media"] ?? "").trim().toLowerCase() !== "print" || mediaSetOnLoad(el) !== null);
  // Links that load nothing must not use up the limit.
  const isInStyleSet = styleSet(elements, base);
  const loading = links.filter((el) => onPage.has(el) && canLoad(el) && isInStyleSet(el) && (canApply(el.attribs["media"] ?? "") || mediaSetOnLoad(el) !== null));
  for (const el of new Set([...loading, ...links])) {
    if (urls.length === MAX_STYLESHEETS) break;
    const url = resolve(el.attribs["href"] ?? "");
    if (el.attribs["href"] !== undefined && url !== null && new URL(url).origin === origin && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/** The address that relative links on the page start from. */
export function baseUrlOf(elements: DomElement[], pageUrl: string | undefined): string | undefined {
  const href = elements.find((el) => el.tagName === "base" && el.namespace === HTML && el.attribs["href"] !== undefined)?.attribs["href"];
  // Links do not take over the query and the fragment.
  const base = href === undefined ? null : (resolveUrl(href, pageUrl)?.split(/[?#]/, 1)[0] ?? null);
  // Browsers ignore these two kinds. Servers refuse a very long address, and joining it to every link is slow.
  return base === null || base.length > MAX_URL || /^(?:data|javascript):/.test(base) ? pageUrl : base;
}

const MAX_URL = 10_000;

/** Without the fragment, which servers do not see. Null for an href that names no address. */
export function resolveUrl(href: string, base: string | undefined): string | null {
  try {
    const url = new URL(href, base);
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** The same, for many links that share a few addresses: joining each to a long base is slow. */
export function urlResolver(base: string | undefined): (href: string) => string | null {
  const known = new Map<string, string | null>();
  return (href) => {
    const found = known.get(href);
    if (found !== undefined) return found;
    const url = resolveUrl(href, base);
    if (known.size < MAX_KNOWN_URLS) known.set(href, url);
    return url;
  };
}
const MAX_KNOWN_URLS = 1_000;

const HTML = "http://www.w3.org/1999/xhtml";

export function isSheetLink(el: DomElement): boolean {
  return el.tagName === "link" && hasRel(el, "stylesheet");
}

export function hasRel(el: DomElement, name: string): boolean {
  return (el.attribs["rel"] ?? "").toLowerCase().split(/\s+/).includes(name);
}

/** Could the <link> load a stylesheet? */
export function canLoad(el: DomElement): boolean {
  const { href = "", type = "", disabled } = el.attribs;
  return el.namespace === HTML && href.trim() !== "" && disabled === undefined && /^(?:|text\/css)$/i.test((type.split(";")[0] ?? "").trim());
}

/** `media="print" onload="this.media='all'"` loads a sheet without holding up the page. A <style> can do the same. */
export function isLateLink(el: DomElement): boolean {
  return el.attribs["onload"] !== undefined && !canApply(el.attribs["media"] ?? "");
}

/** The medium that the onload of a link sets, or null if it does not plainly set one. */
export function mediaSetOnLoad(el: DomElement): string | null {
  const steps = (el.attribs["onload"] ?? "").split(";").map((step) => step.trim()).filter((step) => step !== "" && !/^this\.onload ?= ?null$/.test(step));
  return steps.length === 1 ? (/^this\.media ?= ?(["'])(all|screen)\1$/.exec(steps[0] ?? "")?.[2] ?? null) : null;
}

/**
 * Titles name style sets, of which browsers apply one: the first that a <meta>,
 * a <style> or a <link> names, even if that link then fails to load.
 */
export function styleSet(elements: DomElement[], base: string | undefined): (el: DomElement) => boolean {
  const nameOf = (el: DomElement) => {
    if (el.tagName === "meta") return /^default-style$/i.test(el.attribs["http-equiv"] ?? "") ? el.attribs["content"] : undefined;
    if ((el.attribs["title"] ?? "") === "") return undefined;
    return isStyle(el) || (isSheetLink(el) && canLoad(el) && !hasRel(el, "alternate") && resolveUrl(el.attribs["href"] ?? "", base ?? "https://page.invalid/") !== null) ? el.attribs["title"] : undefined;
  };
  const first = elements.find(nameOf);
  const preferred = first && nameOf(first);
  return (el) => {
    const title = el.attribs["title"] ?? "";
    return title === "" ? !(el.tagName === "link" && hasRel(el, "alternate")) : title === preferred;
  };
}

/** A <style> that browsers read. In MathML it is an unknown element. */
export function isStyle(el: DomElement): boolean {
  return el.tagName === "style" && el.namespace !== "http://www.w3.org/1998/Math/MathML" && /^(?:|text\/css)$/i.test(el.attribs["type"] ?? "");
}
