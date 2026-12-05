// Prints one README screenshot's terminal text: a prompt line, then the
// built CLI's real output for a synthetic demo page, trimmed to the lines
// the image is about. Run by screenshots.sh through `freeze --execute`.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cli = join(root, "dist", "cli.js");
const WIDTH = 100;
/** The batch table is wider than prose; cutting it at 100 would hide the findings column. */
const TABLE_WIDTH = 130;

/** Run the built CLI (dist/, as npx would), returning its lines and exit code. */
function run(args, cwd = root) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { lines: result.stdout.trimEnd().split("\n"), status: result.status };
}

/** The lines of one report section, from its heading up to the next blank line. */
function section(lines, heading) {
  const start = lines.findIndex((line) => line.startsWith(heading));
  const end = lines.indexOf("", start);
  return lines.slice(start, end === -1 ? undefined : end);
}

/** Wrap at WIDTH columns, continuing under the finding's text. */
function wrap(line) {
  const chars = [...line];
  if (chars.length <= WIDTH) return [line];
  const indent = " ".repeat(line.length - line.trimStart().length + 4);
  const out = [];
  let rest = chars;
  let prefix = "";
  while (rest.length > WIDTH - prefix.length) {
    const room = WIDTH - prefix.length;
    const cut = rest.lastIndexOf(" ", room) > room / 2 ? rest.lastIndexOf(" ", room) : room;
    out.push(prefix + rest.slice(0, cut).join("").trimEnd());
    rest = [...rest.slice(cut).join("").trimStart()];
    prefix = indent;
  }
  out.push(prefix + rest.join(""));
  return out;
}

/** Cut a table line at TABLE_WIDTH columns; the table must stay one row per line. */
function cut(line) {
  const chars = [...line];
  if (chars.length <= TABLE_WIDTH) return line;
  if (/^-+$/.test(line)) return "-".repeat(TABLE_WIDTH);
  return `${chars.slice(0, TABLE_WIDTH - 1).join("")}…`;
}

const OMITTED = "  […]";

const shots = {
  fail() {
    const { lines } = run(["--file", "examples/demo/injected.html"]);
    const score = lines.find((line) => line.startsWith("LLM Readiness Score"));
    return [
      "$ semantic-integrity --file examples/demo/injected.html",
      ...lines.slice(0, 2).flatMap(wrap),
      "",
      score,
      OMITTED,
      ...section(lines, "Representation Parity").filter((line) => !line.startsWith("  Layers")).flatMap(wrap),
    ];
  },
  pass() {
    const { lines } = run(["--file", "examples/demo/clean.html"]);
    const headings = lines.filter((line) => /^\S.*\(\d+\/\d+\)$/.test(line) && !line.startsWith("Representation"));
    return [
      "$ semantic-integrity --file examples/demo/clean.html",
      ...lines.slice(0, 3),
      "",
      ...headings,
      ...section(lines, "Representation Parity").filter((line) => !line.startsWith("  Layers")).flatMap(wrap),
    ];
  },
  batch() {
    const { lines, status } = run(["--file", "-r", "batch"], join(root, "examples", "demo"));
    return [
      "$ cd examples/demo && semantic-integrity --file -r batch",
      ...lines.flatMap((line) => (/^(Page|-{10}|batch\/)/.test(line) ? [cut(line)] : wrap(line))),
      "$ echo $?",
      String(status),
    ];
  },
};

const shot = shots[process.argv[2]];
if (shot === undefined) {
  process.stderr.write(`usage: node docs/images/demo.mjs ${Object.keys(shots).join("|")}\n`);
  process.exit(2);
}
process.stdout.write(`${shot().join("\n")}\n`);
