import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { UsageError } from "./usageError.js";

/**
 * Expansion of `--file` arguments into the HTML files to audit.
 *
 * Unix conventions: a directory is walked only with -r/--recursive (like grep
 * or cp), symbolic links met during the walk are never followed, and
 * node_modules and .git are skipped. Output order is deterministic (sorted).
 */

export const DEFAULT_INCLUDE = ["*.html", "*.htm"];
export const DEFAULT_MAX_FILES = 1000;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

export interface CollectOptions {
  recursive: boolean;
  /** Globs a walked file must match (default *.html, *.htm). */
  include: string[];
  /** Globs that exclude walked files and prune directories. */
  exclude: string[];
  maxFiles: number;
}

export interface PageFile {
  /** Path to read, as given or as found under a directory argument. */
  path: string;
  /**
   * POSIX path used for URL mapping: relative to the directory argument it
   * was found under, or to the working directory for a file argument.
   */
  relative: string;
}

export function collectFiles(args: string[], options: CollectOptions, cwd: string = process.cwd()): PageFile[] {
  const include = options.include.map(compileGlob);
  const exclude = options.exclude.map(compileGlob);
  const files: PageFile[] = [];
  const seen = new Set<string>();
  const add = (file: PageFile) => {
    if (seen.has(file.path)) return;
    seen.add(file.path);
    files.push(file);
    if (files.length > options.maxFiles) {
      throw new UsageError(
        `more than ${options.maxFiles} files to audit; narrow them with --include/--exclude or raise --max-files`,
      );
    }
  };

  for (const arg of args) {
    const stats = statOrThrow(arg);
    if (stats.isDirectory()) {
      if (!options.recursive) {
        throw new UsageError(`${arg} is a directory; add -r (--recursive) to audit the HTML files under it`);
      }
      walk(arg, "", { include, exclude }, add);
    } else {
      // A file named on the command line is audited whatever its extension.
      add({ path: arg, relative: toPosix(relative(cwd, arg)) });
    }
  }
  return files;
}

/** A compiled glob; `wholePath` when the glob contains "/" and so matches the relative path, not the name. */
interface Glob {
  regex: RegExp;
  wholePath: boolean;
}

interface Filters {
  include: Glob[];
  exclude: Glob[];
}

function walk(root: string, prefix: string, filters: Filters, add: (file: PageFile) => void): void {
  const entries = readdirSync(join(root, prefix), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isSymbolicLink() || matchesAny(filters.exclude, rel)) continue;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(root, rel, filters, add);
    } else if (entry.isFile() && matchesAny(filters.include, rel)) {
      add({ path: join(root, rel), relative: rel });
    }
  }
}

function statOrThrow(path: string) {
  try {
    return statSync(path);
  } catch {
    throw new UsageError(`cannot read ${path}: no such file or directory`);
  }
}

function compileGlob(glob: string): Glob {
  return { regex: globToRegExp(glob), wholePath: glob.includes("/") };
}

function matchesAny(globs: Glob[], rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return globs.some((glob) => glob.regex.test(glob.wholePath ? rel : name));
}

/**
 * Minimal glob: `**` (any depth), `*` (within one segment), `?` (one
 * character). Case-insensitive, so *.html also matches PAGE.HTML.
 */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i] ?? "";
    if (glob.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      source += ".*";
      i += 1;
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, "i");
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}
