import { createHash } from "node:crypto";
import type * as cheerio from "cheerio";
import type { FetchedResource, SheetHashes } from "../types.js";
import { canApply, type StyleSheet } from "./cssCascade.js";
import { elementsInside, type DomElement } from "./dom.js";
import { baseUrlOf, canLoad, hasRel, isLateLink, isSheetLink, isStyle, mediaSetOnLoad, styleSet, urlResolver } from "./stylesheetLinks.js";

export interface PageSheets {
  sheets: StyleSheet[];
  /** A linked sheet that may apply to the page was not read. */
  hasUnread: boolean;
}

/**
 * The <style> elements and linked sheets that style the page. A sheet that
 * browsers do not apply must not show hidden text to the scan only, so this
 * follows what Chromium does with each reason to skip one.
 */
export function pageSheets($: cheerio.CheerioAPI, linked: readonly (string | FetchedResource)[], pageUrl: string | undefined): PageSheets {
  const elements = elementsInside($, "html");
  const base = baseUrlOf(elements, pageUrl);
  const isInStyleSet = styleSet(elements, base);
  const styles = elements.filter((el) => isStyle(el) && isInStyleSet(el)).map((el): StyleSheet => {
    const media = isLateLink(el) ? mediaSetOnLoad(el) : (el.attribs["media"] ?? "");
    return { css: ownText(el), media: media ?? "", isUnsure: media === null };
  });

  const resolve = urlResolver(base);
  const readUrls = new Set(linked.map((sheet) => (typeof sheet === "string" ? null : sheet.url)));
  const known = new Map<DomElement, string | null>();
  /** The address of a sheet that was read, "" for any other and null for none. */
  const urlOf = (el: DomElement) => {
    let url = known.get(el);
    if (url === undefined) {
      url = resolve(el.attribs["href"] ?? "");
      if (url !== null && !readUrls.has(url)) url = "";
      known.set(el, url);
    }
    return url;
  };
  // Browsers load nothing from an address that cannot be read.
  const canReach = (el: DomElement) => canLoad(el) && (pageUrl === undefined || urlOf(el) !== null);
  const links = elements.filter((el) => isSheetLink(el) && canReach(el) && isInStyleSet(el));
  const isQuirky = $.root()[0]?.["x-mode"] === "quirks";
  const read = linked
    .filter((sheet) => typeof sheet !== "string")
    .flatMap((sheet) => {
      // Without a doctype, a sheet of any type may apply.
      const isCss = isServedAsCss(sheet.contentType);
      return isCss !== false || isQuirky ? linkedCopies(sheet, links, urlOf, isCss !== true) : [];
    })
    // Of two equal rules, the one linked last wins.
    .sort((a, b) => a.position - b.position)
    .map(({ position, ...sheet }) => sheet);
  const bare = linked.filter((sheet) => typeof sheet === "string").map((css): StyleSheet => ({ css, media: "", isLinked: true }));

  const isRead = (el: DomElement) => bare.length > 0 || (urlOf(el) ?? "") !== "";
  const mayColor = (el: DomElement) => !FONTS_ONLY.test((el.attribs["href"] ?? "").trim());
  const hasUnread =
    [...styles, ...read].some(({ isUnsure }) => isUnsure) ||
    linked.some((sheet) => typeof sheet !== "string" && sheet.hashes === null) ||
    links.some((el) => mayColor(el) && (isLateLink(el) ? mediaSetOnLoad(el) === null || !isRead(el) : canApply(el.attribs["media"] ?? "") && !isRead(el))) ||
    elements.some((el) => isStylePreload(el) && canReach(el) && mayColor(el) && canApply(el.attribs["media"] ?? "") && !isRead(el));

  return { sheets: [...styles, ...bare, ...read], hasUnread };
}

/** In an SVG, a <style> can hold elements, whose text is no CSS. */
function ownText(el: DomElement): string {
  return el.children.map((child) => (child.type === "text" ? child.data : "")).join("");
}

/** The sheet for every medium it is linked for, at the first such link, which orders its layers, and at the last. */
function linkedCopies(sheet: FetchedResource, links: DomElement[], urlOf: (el: DomElement) => string | null, isTypeUnsure: boolean): (StyleSheet & { position: number })[] {
  const css = sheet.body ?? "";
  const matches = integrityCheck(css, sheet.hashes);
  const copies = new Map<string, (StyleSheet & { position: number })[]>();
  for (const [position, el] of links.entries()) {
    if (urlOf(el) !== sheet.url) continue;
    const isWhole = matches(el.attribs["integrity"] ?? "");
    if (isWhole === false) continue;
    const media = isLateLink(el) ? mediaSetOnLoad(el) : (el.attribs["media"] ?? "").trim();
    if (media !== null && !canApply(media)) continue;
    const isUnsure = isTypeUnsure || isWhole === null || media === null;
    const key = `${isUnsure} ${media ?? ""}`;
    // Past the limit, one more copy stands for all that is left.
    const isLeft = copies.size >= MAX_COPIES && !copies.has(key);
    const copy = { css, media: isLeft ? "" : (media ?? ""), isLinked: true, isUnsure: isLeft || isUnsure, position };
    const first = copies.get(isLeft ? "" : key)?.[0];
    copies.set(isLeft ? "" : key, first === undefined ? [copy] : [first, copy]);
  }
  return [...copies.values()].flat();
}
const MAX_COPIES = 3;

/** Browsers check the strongest kind of hash that is given. Null when the sheet was cut off. */
function integrityCheck(css: string, hashes: SheetHashes | null | undefined): (integrity: string) => boolean | null {
  const known = new Map<string, string>(Object.entries(hashes ?? {}));
  const hashOf = (kind: string) => {
    const hash = known.get(kind) ?? createHash(kind).update(css).digest("base64");
    known.set(kind, hash);
    return hash;
  };
  return (integrity) => {
    const tokens = integrity.split(/\s+/).map((token) => /^sha-?(256|384|512)-([\w+/-]+=*|=+)(?:\?|$)/.exec(token)).filter((token) => token !== null);
    const strongest = tokens.map(([, bits]) => `sha${bits}`).sort().at(-1);
    if (strongest === undefined) return true;
    if (hashes === null) return null;
    return tokens.some(([, bits, hash = ""]) => `sha${bits}` === strongest && plainBase64(hash) === plainBase64(hashOf(strongest)));
  };
}

function plainBase64(hash: string): string {
  return hash.replace(/=+$/, "").replaceAll("-", "+").replaceAll("_", "/");
}

/** Null when it cannot be told, as when several headers disagree. */
function isServedAsCss(contentType: string | undefined): boolean | null {
  if (contentType === undefined || contentType.trim() === "") return true;
  const types = contentType.split(",").map((type) => type.split(";")[0]?.trim().toLowerCase() === "text/css");
  if (!types.includes(true)) return /unknown/i.test(contentType) ? null : false;
  return types.includes(false) ? null : true;
}

/** These hosts serve nothing but fonts. */
const FONTS_ONLY = /^(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.bunny\.net|use\.typekit\.net)\//i;

/** `rel="preload" as="style" onload="this.rel='stylesheet'"` also loads a sheet late. */
function isStylePreload(el: DomElement): boolean {
  return el.tagName === "link" && hasRel(el, "preload") && /^style$/i.test(el.attribs["as"] ?? "") && el.attribs["onload"] !== undefined;
}
