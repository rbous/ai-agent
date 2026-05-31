/**
 * Hedge-value rejection. When a small/cheap worker LLM doesn't find a field
 * in the source, it likes to write "N/A" / "Not provided" / "Unknown"
 * instead of an empty string. That looks fine in isolation but pollutes
 * downstream filters and means the model gave up rather than re-read.
 *
 * The transform layer treats any hedge sentinel as a validation failure
 * and triggers a repair pass with a stronger prompt. Empty string "" is
 * a valid "truly absent" signal and is preserved.
 */
const HEDGE_SENTINELS = new Set([
  "n/a",
  "na",
  "none",
  "unknown",
  "not provided",
  "not specified",
  "not available",
]);

export function isHedge(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return HEDGE_SENTINELS.has(value.trim().toLowerCase());
}

/**
 * Schema-shape validator: every key present, no hedge strings. Empty
 * string is allowed.
 */
export function validShape(
  obj: unknown,
  schema: Record<string, string>
): obj is Record<string, unknown> {
  if (!obj || typeof obj !== "object") return false;
  const o = obj as Record<string, unknown>;
  for (const k of Object.keys(schema)) {
    if (!(k in o)) return false;
    if (isHedge(o[k])) return false;
  }
  return true;
}
