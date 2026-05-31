import type { AgentEvent, RoutingTraceEntry, MissingConnection } from "@mini-rube/agent/events";
import type { JobSnapshot } from "../api";

/**
 * UI projection of the AgentEvent stream. One reducer, one shape, mirrors
 * the server's `state.ts:applyEvent` pattern — same events, same logic,
 * different concerns (one persists, one renders).
 *
 * The store is a single ordered `timeline` so tool calls and bulk jobs render
 * inline in the conversation, in the order the agent produced them.
 */

export type MessageAttachment = {
  id: string;
  filename: string;
  mimeType: string;
};

export type MessageItem = {
  kind: "message";
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: MessageAttachment[];
};

export type ToolCallItem = {
  kind: "tool-call";
  id: string;
  slug: string;
  argsPreview: unknown;
  startedAt: number;
  status: "running" | "ok" | "error" | "ignored";
  durationMs?: number;
  resultPreview?: unknown;
  errorMessage?: string;
  ignoredReason?: string;
};

export type ConnectionRequestItem = {
  kind: "connection-request";
  id: string;
  toolkit: string;
  reason: string;
  status: "pending" | "connecting" | "connected" | "denied" | "failed";
};

export type AttemptLogItem = {
  kind: "attempt-log";
  id: string;
  phase: "plan" | "attempt" | "result" | "retry";
  message: string;
  data?: unknown;
};

export type JobItem = {
  kind: "job";
  id: string;
  sourceSlug: string;
  sinkMode: "collect" | "append_rows";
  appendToolSlug?: string;
  destinationTitle?: string;
  readSlug?: string;
  hasTransform?: boolean;
  status: "running" | "pending_confirmation" | "completed" | "failed" | "cancelled";
  completed: number;
  failed: number;
  skipped: number;
  total?: number;
  rowsCollected?: number;
  errorSamples?: string[];
  previewRows?: Array<Record<string, unknown>>;
  artifact?: { type: string; name: string; url?: string };
  summary?: string;
};

export type TimelineItem = MessageItem | ToolCallItem | JobItem | ConnectionRequestItem | AttemptLogItem;

export type RoutingTrace = {
  selected: RoutingTraceEntry[];
  missingConnections: MissingConnection[];
  capabilities: string[];
};

export type ChatState = {
  timeline: TimelineItem[];
  activity: string | null;
  routingTrace: RoutingTrace | null;
  expandQueries: Array<{ query: string; matched: boolean }>;
  /** True while a turn is in flight (between user send and "done" event). */
  inFlight: boolean;
  /** Suppress assistant text deltas after an OAuth connect card is shown in-turn. */
  suppressTextAfterConnectionRequest: boolean;
};

export const initialChatState: ChatState = {
  timeline: [],
  activity: null,
  routingTrace: null,
  expandQueries: [],
  inFlight: false,
  suppressTextAfterConnectionRequest: false,
};

export type ChatAction =
  | { type: "user-send"; content: string; attachments?: MessageAttachment[] }
  | { type: "agent-event"; event: AgentEvent }
  | { type: "jobs-sync"; snapshots: JobSnapshot[] }
  | { type: "turn-start" }
  | { type: "turn-end" }
  | { type: "reset" }
  | { type: "connection-status"; toolkit: string; status: "pending" | "connecting" | "connected" | "denied" | "failed" };

let idCounter = 0;
const nextId = () => `m${++idCounter}`;

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "user-send":
      return {
        ...state,
        suppressTextAfterConnectionRequest: false,
        timeline: [
          ...state.timeline,
          {
            kind: "message",
            id: nextId(),
            role: "user",
            content: action.content,
            ...(action.attachments && action.attachments.length > 0
              ? { attachments: action.attachments }
              : {}),
          },
        ],
      };

    case "turn-start":
      return { ...state, inFlight: true, suppressTextAfterConnectionRequest: false };

    case "turn-end":
      return { ...state, inFlight: false, activity: null, suppressTextAfterConnectionRequest: false };

    case "agent-event":
      return applyEvent(state, action.event);

    case "jobs-sync":
      return syncJobs(state, action.snapshots);

    case "connection-status":
      return {
        ...state,
        timeline: state.timeline.map((item) =>
          item.kind === "connection-request" && item.toolkit === action.toolkit
            ? { ...item, status: action.status }
            : item
        ),
      };

    case "reset":
      return initialChatState;
  }
}

/**
 * Merge polled job snapshots into the timeline. The per-turn SSE closes when
 * the turn ends, so background (append_to_sheet) jobs that keep running are
 * tracked by polling /api/jobs; the snapshot is authoritative for counts and
 * status. Updates an existing job item in place, or appends if SSE missed the
 * start event.
 */
function syncJobs(state: ChatState, snapshots: JobSnapshot[]): ChatState {
  if (snapshots.length === 0) return state;
  let timeline = state.timeline;
  for (const snap of snapshots) {
    const idx = timeline.findIndex((i) => i.kind === "job" && i.id === snap.id);
    const fields: Omit<JobItem, "kind"> = {
      id: snap.id,
      sourceSlug: snap.sourceSlug,
      sinkMode: snap.sinkMode,
      appendToolSlug: snap.appendToolSlug,
      destinationTitle: snap.destinationTitle,
      readSlug: snap.readSlug,
      hasTransform: snap.hasTransform,
      status: snap.status,
      completed: snap.completed,
      failed: snap.failed,
      skipped: snap.skipped,
      total: snap.total,
      rowsCollected: snap.rowsCollected,
      errorSamples: snap.errorSamples,
      previewRows: snap.previewRows,
      summary: snap.summary,
      artifact: snap.artifact,
    };
    if (idx >= 0) {
      timeline = timeline.map((it, k) =>
        k === idx ? { ...(it as JobItem), ...fields } : it
      );
    } else {
      timeline = [...timeline, { kind: "job", ...fields }];
    }
  }
  return { ...state, timeline };
}

// Same shape as server-side applyEvent — the events.ts module is the
// shared contract between server projection, UI projection, and SSE wire.
function applyEvent(state: ChatState, event: AgentEvent): ChatState {
  switch (event.type) {
    case "activity":
      return { ...state, activity: event.label };

    case "routing-trace":
      return {
        ...state,
        routingTrace: {
          selected: event.selected,
          missingConnections: event.missingConnections,
          capabilities: event.capabilities,
        },
      };

    case "attempt-log":
      return {
        ...state,
        timeline: [
          ...state.timeline,
          {
            kind: "attempt-log",
            id: nextId(),
            phase: event.phase,
            message: event.message,
            data: event.data,
          },
        ],
      };

    case "text-delta":
      if (state.suppressTextAfterConnectionRequest) return state;
      return { ...state, timeline: appendDelta(state.timeline, event.delta) };

    case "tool-call-start":
      return {
        ...state,
        timeline: [
          ...state.timeline,
          {
            kind: "tool-call",
            id: event.id,
            slug: event.slug,
            argsPreview: event.argsPreview,
            startedAt: Date.now(),
            status: "running",
          },
        ],
      };

    case "tool-call-result":
      return updateToolCall(state, event.id, (c) => ({
        ...c,
        status: "ok",
        durationMs: event.durationMs,
        resultPreview: event.resultPreview,
      }));

    case "tool-call-error":
      return updateToolCall(state, event.id, (c) => ({
        ...c,
        status: "error",
        durationMs: event.durationMs,
        errorMessage: event.error.message,
      }));

    case "tool-call-ignored": {
      const exists = state.timeline.some((i) => i.kind === "tool-call" && i.id === event.id);
      if (exists) {
        return updateToolCall(state, event.id, (c) => ({ ...c, status: "ignored", ignoredReason: event.reason }));
      }
      // Ignored calls may have no preceding tool-call-start; materialize one.
      return {
        ...state,
        timeline: [
          ...state.timeline,
          {
            kind: "tool-call",
            id: event.id,
            slug: event.slug,
            argsPreview: undefined,
            startedAt: Date.now(),
            status: "ignored",
            ignoredReason: event.reason,
          },
        ],
      };
    }

    case "expand-tools":
      return {
        ...state,
        activity: "Searching for tools...",
        expandQueries: [...state.expandQueries, { query: event.query, matched: event.matched }],
      };

    case "bulk-job-started":
      return {
        ...state,
        timeline: [
          ...state.timeline,
          {
            kind: "job",
            id: event.jobId,
            sourceSlug: event.sourceSlug,
            sinkMode: event.sinkMode,
            appendToolSlug: event.appendToolSlug,
            destinationTitle: event.destinationTitle,
            readSlug: event.readSlug,
            hasTransform: event.hasTransform,
            status: "running",
            completed: 0,
            failed: 0,
            skipped: 0,
          },
        ],
      };

    case "bulk-job-progress":
      return updateJob(state, event.jobId, (j) => ({
        ...j,
        completed: event.completed,
        failed: event.failed,
        skipped: event.skipped,
        total: event.total,
      }));

    case "bulk-job-canary-waiting":
      return updateJob(state, event.jobId, (j) => ({
        ...j,
        status: "pending_confirmation",
        previewRows: event.previewRows,
      }));

    case "bulk-job-artifact":
      return updateJob(state, event.jobId, (j) => ({
        ...j,
        artifact: { type: event.artifact.type, name: event.artifact.name, url: event.artifact.url },
      }));

    case "bulk-job-complete":
      return updateJob(state, event.jobId, (j) => ({
        ...j,
        status: event.status,
        summary: event.summary,
        rowsCollected: event.rowsCollected,
        skipped: event.skipped ?? j.skipped,
        failed: event.failed ?? j.failed,
        errorSamples: event.errorSamples,
      }));

    case "request-connection":
      return {
        ...state,
        suppressTextAfterConnectionRequest: true,
        timeline: [
          ...state.timeline,
          {
            kind: "connection-request",
            id: nextId(),
            toolkit: event.toolkit,
            reason: event.reason,
            status: "pending",
          },
        ],
      };

    case "done":
      return { ...state, inFlight: false, activity: null, suppressTextAfterConnectionRequest: false };

    default:
      return state;
  }
}

function updateToolCall(
  state: ChatState,
  id: string,
  fn: (c: ToolCallItem) => ToolCallItem
): ChatState {
  return {
    ...state,
    timeline: state.timeline.map((item) =>
      item.kind === "tool-call" && item.id === id ? fn(item) : item
    ),
  };
}

function updateJob(state: ChatState, id: string, fn: (j: JobItem) => JobItem): ChatState {
  return {
    ...state,
    timeline: state.timeline.map((item) => (item.kind === "job" && item.id === id ? fn(item) : item)),
  };
}

function appendDelta(timeline: TimelineItem[], delta: string): TimelineItem[] {
  // Append into the last bubble only if it's an assistant message; otherwise
  // start a new one. After a tool-call/job item, the next delta opens a fresh
  // assistant bubble — that's what interleaves text and tool calls organically.
  const last = timeline[timeline.length - 1];
  if (last?.kind === "message" && last.role === "assistant") {
    return [...timeline.slice(0, -1), { ...last, content: last.content + delta }];
  }
  return [...timeline, { kind: "message", id: nextId(), role: "assistant", content: delta }];
}
