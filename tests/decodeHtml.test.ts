import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditFiles } from "../src/batch/fileBatch.js";
import { fetchPage } from "../src/fetch/fetchPage.js";
import { auditSnapshot } from "../src/index.js";
import { decodeHtml } from "../src/parse/decodeHtml.js";
import type { AuditResult } from "../src/types.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = new URL("https://shop.example.com/products/spoon");

afterEach(() => vi.unstubAllGlobals());

/** Node has no legacy encoders, so the two Japanese strings used here are spelled out in bytes. */
const BYTES = {
  Shift_JIS: { "匙": [0x8d, 0xfa], "円": [0x89, 0x7e] },
  "EUC-JP": { "匙": [0xba, 0xfc], "円": [0xb1, 0xdf] },
  "UTF-8": { "匙": [0xe5, 0x8c, 0x99], "円": [0xe5, 0x86, 0x86] },
};
type Encoding = keyof typeof BYTES;

function encode(text: string, encoding: Encoding): Buffer {
  const table: Record<string, number[]> = BYTES[encoding];
  return Buffer.from([...text].flatMap((char) => table[char] ?? [char.charCodeAt(0)]));
}

/** A product page whose JSON-LD price matches the visible 100円. */
function productPage(encoding: Encoding, head = ""): Buffer {
  const jsonLd = { "@type": "Product", name: "匙", offers: { "@type": "Offer", price: "100", priceCurrency: "JPY" } };
  return encode(
    `<html><head>${head}<title>匙</title><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head>` +
      `<body><h1>匙</h1><p>100円</p></body></html>`,
    encoding,
  );
}

function stubPage(body: Buffer, contentType: string) {
  vi.stubGlobal("fetch", async (url: string | URL) =>
    url.toString() === PAGE.toString()
      ? new Response(body, { headers: { "content-type": contentType } })
      : new Response("", { status: 404 }),
  );
}

/** The JSON-LD price was compared with the visible 100円 and found there. */
function expectPriceSeen(result: AuditResult) {
  const parity = result.findings.filter((finding) => finding.id.startsWith("parity."));
  expect(parity.find((finding) => finding.id === "parity.support")?.severity).toBe("pass");
  expect(parity.map((finding) => finding.id)).not.toContain("parity.machine-only.price");
}

describe("a declared encoding is honored end to end", () => {
  it.each<[string, Encoding, string, string]>([
    ["Shift_JIS in the header", "Shift_JIS", "text/html; charset=Shift_JIS", ""],
    ["Shift_JIS in <meta charset>", "Shift_JIS", "text/html", '<meta charset="Shift_JIS">'],
    ["EUC-JP in the header", "EUC-JP", 'text/html; charset="euc-jp"', ""],
    [
      "EUC-JP in <meta http-equiv>",
      "EUC-JP",
      "text/html",
      '<meta content="text/html; charset=EUC-JP" http-equiv="Content-Type">',
    ],
    ["UTF-8 in the header", "UTF-8", "text/html; charset=utf-8", ""],
    ["UTF-8 undeclared", "UTF-8", "text/html", ""],
    ["an invalid header label over a valid <meta>", "Shift_JIS", "text/html; charset=bogus", '<meta charset="x-sjis">'],
    ["only invalid labels on a UTF-8 page", "UTF-8", "text/html; charset=bogus", '<meta charset="nope">'],
  ])("%s", async (_label, encoding, contentType, head) => {
    stubPage(productPage(encoding, head), contentType);
    const snapshot = await fetchPage(PAGE, { delayMs: 0 });
    expect(snapshot.html).toContain("<h1>匙</h1><p>100円</p>");
    expectPriceSeen(auditSnapshot(snapshot));
  });

  it("applies the size limit to bytes received, not decoded characters", async () => {
    const body = productPage("Shift_JIS");
    stubPage(body, "text/html; charset=Shift_JIS");
    await expect(fetchPage(PAGE, { delayMs: 0, maxBytes: body.byteLength })).resolves.toBeDefined();
    await expect(fetchPage(PAGE, { delayMs: 0, maxBytes: body.byteLength - 1 })).rejects.toMatchObject({ kind: "too-large" });
  });
});

describe("local pages use the same rules", { timeout: 30_000 }, () => {
  const body = productPage("Shift_JIS", '<meta charset="Shift_JIS">');
  const path = join(mkdtempSync(join(tmpdir(), "si-enc-")), "spoon.html");
  writeFileSync(path, body);

  it.each([
    ["--file", ["--file", path]],
    ["--stdin", ["--stdin"]],
  ])("%s", (_label, args) => {
    const { stdout } = spawnSync(process.execPath, ["--import", "tsx", join(root, "src/cli.ts"), ...args, "--json"], {
      cwd: root,
      input: body,
      encoding: "utf8",
    });
    expectPriceSeen(JSON.parse(stdout));
  });

  it("file batch", () => {
    const [item] = auditFiles([{ path, relative: "spoon.html" }], { baseUrl: PAGE.origin, site: {}, maxBytes: 10_000 });
    if (item === undefined || !("result" in item)) throw new Error("expected an audited page");
    expectPriceSeen(item.result);
  });
});

describe("conflicting and unusual declarations", () => {
  const sjis = (head: string) => encode(`${head}円`, "Shift_JIS");
  const utf8 = (head: string) => encode(`${head}円`, "UTF-8");

  it("prefers the byte order mark to the header and <meta>", () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('<meta charset="Shift_JIS">')]);
    expect(decodeHtml(bytes, "text/html; charset=EUC-JP")).toBe('<meta charset="Shift_JIS">円');
  });

  it.each([
    ["utf-16le", [0xff, 0xfe, 0x86, 0x51]],
    ["utf-16be", [0xfe, 0xff, 0x51, 0x86]],
  ])("reads a %s byte order mark", (_label, bytes) => {
    expect(decodeHtml(Buffer.from(bytes))).toBe("円");
  });

  it("prefers the header to <meta>", () => {
    expect(decodeHtml(sjis('<meta charset="utf-8">'), "text/html; charset=Shift_JIS")).toMatch(/円$/);
    expect(decodeHtml(utf8('<meta charset="Shift_JIS">'), "text/html; charset=utf-8")).toMatch(/円$/);
  });

  it("uses the last of several Content-Type headers", () => {
    expect(decodeHtml(utf8(""), "text/html; charset=iso-8859-1, text/html; charset=utf-8")).toBe("円");
    expect(decodeHtml(sjis(""), "text/html; charset=Shift_JIS, text/html")).toBe("円");
  });

  it("ignores header parameters whose name only ends in charset", () => {
    expect(decodeHtml(sjis(""), "text/html; x-charset=utf-8; charset=Shift_JIS")).toBe("円");
  });

  it("skips an unknown <meta> label for the next one", () => {
    expect(decodeHtml(sjis('<meta charset="bogus"><meta charset="Shift_JIS">'))).toMatch(/円$/);
  });

  it.each([
    ["a comment", '<!-- <meta charset="Shift_JIS"> -->'],
    ["a script", `<script>'<meta charset="Shift_JIS">'</script>`],
    ["another meta's content", '<meta name="description" content="charset=Shift_JIS">'],
  ])("ignores a declaration inside %s", (_label, head) => {
    expect(decodeHtml(utf8(head))).toMatch(/円$/);
  });

  it("reads a <meta> that claims UTF-16 as UTF-8", () => {
    expect(decodeHtml(utf8('<meta charset="utf-16">'))).toMatch(/円$/);
  });

  it("replaces undecodable bytes instead of failing", () => {
    expect(decodeHtml(Buffer.from([0x41, 0xff]), "text/html; charset=utf-8")).toBe("A\ufffd");
    expect(decodeHtml(new Uint8Array())).toBe("");
  });
});
