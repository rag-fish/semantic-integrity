import { loadHtmlUpToLimit } from "./loadHtml.js";

/** Only the start of the page is searched for a <meta> encoding declaration. */
const META_SCAN_BYTES = 64 * 1024;

type Decoder = InstanceType<typeof TextDecoder>;

const CHARSET = /charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;,"']+))/i;

/**
 * Decode an HTML page as a browser would: byte order mark, then the
 * Content-Type header, then <meta>, then UTF-8. When declarations conflict
 * the earlier source wins. A label the Encoding Standard does not know is
 * skipped, so the next source decides. Undecodable bytes become U+FFFD.
 */
export function decodeHtml(bytes: Uint8Array, contentType?: string | null): string {
  const decoder =
    bomDecoder(bytes) ?? headerDecoder(contentType) ?? metaDecoder(bytes) ?? new TextDecoder("utf-8");
  return decoder.decode(bytes);
}

/** The same for a stylesheet, which has no <meta>. */
export function decodeCss(bytes: Uint8Array, contentType?: string | null): string {
  return (bomDecoder(bytes) ?? headerDecoder(contentType) ?? new TextDecoder("utf-8")).decode(bytes);
}

function bomDecoder(bytes: Uint8Array): Decoder | undefined {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return new TextDecoder("utf-8");
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be");
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le");
  return undefined;
}

/**
 * fetch joins repeated Content-Type headers with commas; as in browsers, the
 * last one wins. Only a parameter named exactly `charset` counts.
 */
function headerDecoder(contentType: string | null | undefined): Decoder | undefined {
  for (const value of (contentType ?? "").split(",").reverse()) {
    const parameter = value.split(";").slice(1).find((part) => /^\s*charset\s*=/i.test(part));
    const decoder = decoderFor(charsetParam(parameter));
    if (decoder !== undefined) return decoder;
  }
  return undefined;
}

/** The first <meta charset> or <meta http-equiv="content-type"> with a known label. */
function metaDecoder(bytes: Uint8Array): Decoder | undefined {
  // latin1 maps every byte to one character, so ASCII markup survives any ASCII-compatible encoding.
  // ISO-2022-JP text can look like thousands of unclosed tags here ("<R" is 社), so
  // the nesting limit only ends the search; the decoded page is what it applies to.
  const $ = loadHtmlUpToLimit(Buffer.from(bytes.subarray(0, META_SCAN_BYTES)).toString("latin1"));
  for (const el of $("meta").toArray()) {
    const meta = $(el);
    const isContentType = meta.attr("http-equiv")?.trim().toLowerCase() === "content-type";
    const label = meta.attr("charset") ?? (isContentType ? charsetParam(meta.attr("content")) : undefined);
    const decoder = decoderFor(label);
    // The tag was readable as ASCII, so a UTF-16 label is wrong; the HTML standard reads it as UTF-8.
    if (decoder !== undefined) return decoder.encoding.startsWith("utf-16") ? new TextDecoder("utf-8") : decoder;
  }
  return undefined;
}

function charsetParam(text: string | undefined): string | undefined {
  const match = CHARSET.exec(text ?? "");
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

/** A decoder for the label, or undefined when it is missing or unknown. */
function decoderFor(label: string | undefined): Decoder | undefined {
  if (label === undefined) return undefined;
  try {
    return new TextDecoder(label);
  } catch {
    return undefined;
  }
}
