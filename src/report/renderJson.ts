import type { AuditResult } from "../types.js";

/** Render an AuditResult as pretty-printed JSON (stable, machine-readable). */
export function renderJson(result: AuditResult): string {
  return JSON.stringify(result, null, 2);
}
