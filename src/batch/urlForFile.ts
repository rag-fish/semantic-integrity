import { validateUrl } from "../fetch/fetchPage.js";

/**
 * The URL a file would be served at: `relative` (POSIX) resolved against
 * `baseUrl`, the way a static host serves a directory. `index.html` and
 * `index.htm` map to their directory (`blog/index.html` → `<base>/blog/`).
 * A base URL may carry a path prefix (`https://example.com/docs`).
 */
export function urlForFile(baseUrl: string, relative: string): string {
  const base = validateUrl(baseUrl);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const segments = relative.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === "..")) {
    throw new Error(`${relative} is outside the directory mapped to --base-url`);
  }
  const last = segments.at(-1) ?? "";
  if (/^index\.html?$/i.test(last)) segments[segments.length - 1] = "";
  return new URL(segments.map(encodeURIComponent).join("/"), base).toString();
}
