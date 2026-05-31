// Minimal local shape — executor must not import tool-router (DAG: executor is
// a lower layer). The schema type here is structurally compatible with the
// inputParameters field on RoutedTool but kept local to avoid coupling.
type ToolInputSchema =
  | { properties?: Record<string, { type?: string; default?: unknown }> }
  | null
  | undefined;

// Matches parameter key names that indicate heavy per-item content.
// Intent: a boolean flag whose name sounds like it fetches content bodies
// (payload, full, verbose, html, ...) is almost certainly `true` by default and
// is the knob to turn off first. Inverse flags like `ids_only` describe the
// presence of the heavy content they suppress — they must not be touched.
const HEAVY = /payload|content|full|verbose|attachment|body|html|raw|detail/i;

/**
 * Schema-driven 413 payload reducer. Inspects the tool's own JSON-schema param
 * list instead of hardcoding toolkit-specific flag names, so every current and
 * future toolkit gets 413 recovery for free without adding adapter code.
 *
 * Returns a shallow copy of args with heavy-content boolean flags forced to
 * false, or null if nothing could be stripped (schema missing, all flags already
 * false, or no matching flags exist).
 */
export function reduceArgsBySchema(
  schema: unknown,
  args: Record<string, unknown>
): Record<string, unknown> | null {
  const s = schema as ToolInputSchema;
  const properties = s?.properties;
  if (properties == null) return null;

  const reduced: Record<string, unknown> = { ...args };
  let changed = false;

  for (const [key, spec] of Object.entries(properties)) {
    if (spec == null) continue;
    if (spec.type !== "boolean") continue;
    if (!HEAVY.test(key)) continue;

    const current = key in args ? args[key] : spec.default;
    if (current === false) continue;

    reduced[key] = false;
    changed = true;
  }

  return changed ? reduced : null;
}
