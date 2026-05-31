import type { ToolCallIgnoredReason } from "@mini-rube/agent/events";

/**
 * Map machine-readable AgentEvent reasons to user-facing copy. The agent
 * never types display strings — they live here. Localising or rewording
 * is a one-line change with no risk of touching agent behaviour.
 */

export const IGNORED_REASON_LABEL: Record<ToolCallIgnoredReason, string> = {
  "shadowed-by-bulk": "ignored — bulk mode took over",
  "model-chose-other": "ignored — model picked a different tool",
  "missing-connection": "ignored — toolkit not connected",
  "duplicate": "ignored — duplicate call",
  "after-expand": "ignored — fired after expand_tools",
};

export function ignoredLabel(reason: ToolCallIgnoredReason): string {
  return IGNORED_REASON_LABEL[reason] ?? "ignored";
}

export function jobStatusLabel(
  status: "running" | "pending_confirmation" | "completed" | "failed" | "cancelled"
): string {
  switch (status) {
    case "running": return "running";
    case "pending_confirmation": return "waiting for approval";
    case "completed": return "complete";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
  }
}

/** "100/250 — read gmail" style. UI uses; agent emits raw numbers. */
export function progressLabel(args: {
  completed: number;
  total?: number;
  slugLabel?: string;
}): string {
  const sof = args.total ? `${args.completed}/${args.total}` : `${args.completed}`;
  return args.slugLabel ? `${sof} — ${args.slugLabel}` : sof;
}

/** GOOGLESUPER_FETCH_EMAILS -> "Fetch Emails" (toolkit dropped; see toolkitOf). */
export function slugDisplay(slug: string): string {
  const parts = slug.split("_");
  const rest = parts.length > 1 ? parts.slice(1) : parts;
  const titled = rest.map((w) => (w ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w)).join(" ");
  return titled || slug;
}

/** GOOGLESUPER_FETCH_EMAILS -> "googlesuper". Empty if the slug has no prefix. */
export function toolkitOf(slug: string): string {
  const parts = slug.split("_");
  return parts.length > 1 ? (parts[0]?.toLowerCase() ?? "") : "";
}
