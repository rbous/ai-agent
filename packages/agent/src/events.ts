/**
 * AgentEvent — the wire-format the agent emits.
 *
 * This file is a pure type module: no runtime imports, no Node deps.
 * The web frontend imports it via `@mini-rube/agent/events`; the server
 * imports it transitively via `@mini-rube/agent`. Same shape, both sides.
 *
 * UI labelling lives in the frontend. The agent emits semantic events with
 * machine-readable `reason` fields; the UI maps those to display copy.
 * That way changing "skipped" to "ignored" is a one-line UI change.
 */

export type ToolCallIgnoredReason =
  | "shadowed-by-bulk"
  | "model-chose-other"
  | "missing-connection"
  | "duplicate"
  | "after-expand";

export type RoutingTraceEntry = {
  slug: string;
  toolkit: string;
  score: number;
  source: "embedding" | "lexical" | "prereq" | "expand";
};

export type MissingConnection = {
  toolkit: string;
  topToolSlug: string;
  score: number;
};

export type ExecErrorShape = {
  code: string;
  message: string;
  hint?: string;
};

export type AttemptLogPhase = "plan" | "attempt" | "result" | "retry";

/** Discriminated union — exhaustive in switch statements. */
export type AgentEvent =
  | { type: "routing-trace"; selected: RoutingTraceEntry[]; missingConnections: MissingConnection[]; capabilities: string[] }
  | { type: "attempt-log"; phase: AttemptLogPhase; message: string; data?: unknown }
  | { type: "activity"; label: string | null }
  | { type: "text-delta"; delta: string }
  | { type: "tool-call-start"; id: string; slug: string; argsPreview: unknown }
  | { type: "tool-call-progress"; id: string; completed: number; total?: number; label?: string }
  | { type: "tool-call-result"; id: string; ok: true; durationMs: number; resultPreview: unknown }
  | { type: "tool-call-error"; id: string; ok: false; durationMs: number; error: ExecErrorShape }
  | { type: "tool-call-ignored"; id: string; slug: string; reason: ToolCallIgnoredReason }
  | { type: "expand-tools"; query: string; added: Array<{ slug: string; toolkit: string }>; matched: boolean }
  | { type: "bulk-job-started"; jobId: string; sourceSlug: string; sinkMode: "collect" | "append_rows"; appendToolSlug?: string; appendArgsBase?: Record<string, unknown>; appendValuesField?: string; destinationTitle?: string; readSlug?: string; hasTransform?: boolean }
  | { type: "bulk-job-progress"; jobId: string; completed: number; failed: number; skipped: number; total?: number }
  | { type: "bulk-job-canary-waiting"; jobId: string; previewRows: Array<Record<string, unknown>> }
  | { type: "bulk-job-artifact"; jobId: string; artifact: { type: string; name: string; url?: string; externalId?: string } }
  | { type: "bulk-job-complete"; jobId: string; status: "completed" | "failed" | "cancelled"; rowsCollected?: number; skipped?: number; failed?: number; errorSamples?: string[]; summary?: string }
  | { type: "request-connection"; toolkit: string; reason: string }
  | { type: "done"; rounds: number };

export type AgentEventHandler = (event: AgentEvent) => void;
