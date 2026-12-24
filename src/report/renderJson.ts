import type { AuditResult } from "../types.js";
import { terminalSafeJson } from "./terminalSafe.js";

/** Render an AuditResult as pretty-printed JSON (stable, machine-readable). */
export function renderJson(result: AuditResult): string {
  return terminalSafeJson(JSON.stringify(result, null, 2));
}
