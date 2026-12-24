/**
 * Page text is hostile (docs/SECURITY.md): printed raw, its control
 * characters could clear the screen, recolor output, set the window title or
 * forge report lines. Renderers pass everything they print through here;
 * the collected data keeps the original text.
 */

/** Tabs and line breaks: one space, so page text cannot start a line of its own. */
const LINE_BREAKS = /[\t\n\v\f\r\u2028\u2029]+/g;
/**
 * C0 and C1 controls, DEL, and bidirectional overrides and isolates, which
 * reorder a line. The marks U+061C, U+200E and U+200F stay: Arabic and Hebrew
 * text uses them, and they only affect the neutral characters beside them.
 */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
/** The subset that JSON.stringify leaves raw. */
const RAW_IN_JSON = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** One line of text with every control character shown as a visible \uXXXX escape. */
export function terminalSafe(text: string): string {
  return text.replace(LINE_BREAKS, " ").replace(CONTROLS, escapeCharacter);
}

/**
 * A copy of `value` with terminalSafe applied to every string in it.
 * Renderers call this before they truncate or align, so widths are measured
 * on the text that is printed.
 */
export function terminalSafeStrings<T>(value: T): T {
  if (typeof value === "string") return terminalSafe(value) as T;
  if (Array.isArray(value)) return value.map(terminalSafeStrings) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, terminalSafeStrings(entry)])) as T;
}

/**
 * Serialized JSON with the control characters JSON.stringify leaves raw
 * written as \uXXXX. They only occur inside strings, so parsing the result
 * still returns the original text.
 */
export function terminalSafeJson(json: string): string {
  return json.replace(RAW_IN_JSON, escapeCharacter);
}

function escapeCharacter(char: string): string {
  return `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
}
