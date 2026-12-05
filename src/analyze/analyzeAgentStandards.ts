import type { FetchedResource, Finding, ParsedPage } from "../types.js";

const CATEGORY = "standards" as const;

/** Members the UCP spec requires inside the profile's `ucp` object (verified 2026-12-05). */
const UCP_REQUIRED_MEMBERS = ["version", "services", "payment_handlers"];

/**
 * Agent-commerce and agent-tool standards (non-scoring, detection only; ADR-0005).
 * Reports only what docs/standards-landscape.md confirmed is statically
 * observable. Absence is never reported: none of these is expected of a site.
 * ACP has no documented public signal, so there is nothing to detect.
 */
export function analyzeAgentStandards(parsed: ParsedPage, ucpProfile: FetchedResource | undefined): Finding[] {
  return [...ucpFindings(ucpProfile), ...webMcpFindings(parsed)];
}

function ucpFindings(resource: FetchedResource | undefined): Finding[] {
  const status = resource?.statusCode;
  if (resource === undefined || status === undefined || status < 200 || status >= 300) return [];

  const profile = parseJsonObject(resource.body ?? "");
  const ucp = profile?.["ucp"];
  if (!isObject(ucp)) {
    return [info("standards.ucp.unrecognized", "/.well-known/ucp responds, but not with a UCP profile (no 'ucp' object)", resource.url)];
  }
  const version = typeof ucp["version"] === "string" ? ucp["version"] : "unknown";
  const missing = UCP_REQUIRED_MEMBERS.filter((member) => ucp[member] === undefined);
  if (missing.length > 0) {
    return [
      warn(
        "standards.ucp.incomplete",
        `UCP business profile detected (version ${version}) but missing required member(s)`,
        missing.map((m) => `ucp.${m}`).join(", "),
      ),
    ];
  }
  return [info("standards.ucp.detected", `UCP business profile detected (version ${version})`, resource.url)];
}

function webMcpFindings(parsed: ParsedPage): Finding[] {
  const { declarativeToolForms, toolsIframes, imperativeRegistrationText } = parsed.webMcp;
  const findings: Finding[] = [];
  if (declarativeToolForms.length > 0) {
    findings.push(
      info(
        "standards.webmcp.declarative",
        "WebMCP declarative tool form(s) detected (explainer proposal, not in the spec)",
        declarativeToolForms.join(", "),
      ),
    );
  }
  if (toolsIframes > 0) {
    findings.push(info("standards.webmcp.iframe", `WebMCP delegated to ${toolsIframes} iframe(s) via allow="tools"`));
  }
  if (imperativeRegistrationText) {
    findings.push({
      ...info("standards.webmcp.imperative", "Inline script appears to register WebMCP tools (modelContext.registerTool)"),
      heuristic: true,
    });
  }
  return findings;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function info(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "info", message, detail };
}
function warn(id: string, message: string, detail?: string): Finding {
  return { id, category: CATEGORY, severity: "warn", message, detail };
}
