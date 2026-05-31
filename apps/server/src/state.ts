import type { AgentEvent, RoutingTraceEntry, MissingConnection } from "@mini-rube/agent/events";
import type { JobHandle } from "@mini-rube/bulk-jobs";

/**
 * In-memory state store. Owned by the app, not any package. All package
 * code emits events; this module's `applyEvent` is the single place that
 * mutates server-side state.
 *
 * Single user, single machine. Restart clears everything. Persistence
 * lives in a hypothetical future package.
 */

const USER_ID = "candidate";

export type Session = {
  id: string;
  userId: string;
  createdAt: string;
  lastActivity: string;
};

export type ToolCall = {
  id: string;
  slug: string;
  startedAt: string;
  durationMs?: number;
  ok?: boolean;
  errorCode?: string;
  argsPreview: unknown;
  resultPreview?: unknown;
  ignoredReason?: string;
};

export type Artifact = {
  jobId: string;
  type: string;
  name: string;
  url?: string;
  externalId?: string;
  createdAt: string;
};

export type JobSnapshot = {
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
  previewRows?: Array<Record<string, unknown>>;
  summary?: string;
  rowsCollected?: number;
  errorSamples?: string[];
};

export type SessionState = {
  session: Session;
  activity: string | null;
  toolCalls: ToolCall[];
  attemptLogs: Array<{ at: string; phase: "plan" | "attempt" | "result" | "retry"; message: string; data?: unknown }>;
  lastRoutingTrace: { selected: RoutingTraceEntry[]; missingConnections: MissingConnection[]; capabilities: string[] } | null;
  jobs: Map<string, JobSnapshot>;
  artifacts: Artifact[];
};

const sessions = new Map<string, SessionState>();
// Job handles aren't serialisable so they live separately from the snapshot.
const jobHandles = new Map<string, JobHandle>();

const MAX_TOOL_CALLS = 50;
const MAX_ATTEMPT_LOGS = 120;

export function createOrTouchSession(incoming: string | undefined): Session {
  const id = incoming && sessions.has(incoming) ? incoming : crypto.randomUUID();
  const now = new Date().toISOString();
  const existing = sessions.get(id);
  if (existing) {
    existing.session.lastActivity = now;
    return existing.session;
  }
  const session: Session = { id, userId: USER_ID, createdAt: now, lastActivity: now };
  sessions.set(id, {
    session,
    activity: null,
    toolCalls: [],
    attemptLogs: [],
    lastRoutingTrace: null,
    jobs: new Map(),
    artifacts: [],
  });
  return session;
}

export function getSessionState(sessionId: string): SessionState | undefined {
  return sessions.get(sessionId);
}

/**
 * Wipe per-session conversation state while preserving the session record
 * (so the cookie stays valid). Used by the "new task" button to escape
 * accumulated message history without restarting the server.
 */
export function resetSessionState(sessionId: string): boolean {
  const s = sessions.get(sessionId);
  if (!s) return false;
  s.activity = null;
  s.toolCalls = [];
  s.attemptLogs = [];
  s.lastRoutingTrace = null;
  s.jobs.clear();
  s.artifacts = [];
  s.session.lastActivity = new Date().toISOString();
  return true;
}

export function registerJobHandle(jobId: string, handle: JobHandle): void {
  jobHandles.set(jobId, handle);
}

export function getJobHandle(jobId: string): JobHandle | undefined {
  return jobHandles.get(jobId);
}

/**
 * Project an AgentEvent into the session state. The single point of mutation
 * means "what does the server know" is fully derived from the event stream;
 * if a polling endpoint shows stale data, the bug is in the events.
 */
export function applyEvent(sessionId: string, event: AgentEvent): void {
  const s = sessions.get(sessionId);
  if (!s) return;

  switch (event.type) {
    case "activity":
      s.activity = event.label;
      break;

    case "routing-trace":
      s.lastRoutingTrace = {
        selected: event.selected,
        missingConnections: event.missingConnections,
        capabilities: event.capabilities,
      };
      break;

    case "attempt-log":
      s.attemptLogs.unshift({
        at: new Date().toISOString(),
        phase: event.phase,
        message: event.message,
        data: event.data,
      });
      if (s.attemptLogs.length > MAX_ATTEMPT_LOGS) s.attemptLogs.length = MAX_ATTEMPT_LOGS;
      break;

    case "tool-call-start":
      s.toolCalls.unshift({
        id: event.id,
        slug: event.slug,
        startedAt: new Date().toISOString(),
        argsPreview: event.argsPreview,
      });
      if (s.toolCalls.length > MAX_TOOL_CALLS) s.toolCalls.length = MAX_TOOL_CALLS;
      break;

    case "tool-call-result":
    case "tool-call-error": {
      const call = s.toolCalls.find((c) => c.id === event.id);
      if (!call) return;
      call.durationMs = event.durationMs;
      call.ok = event.ok;
      if (event.ok) call.resultPreview = event.resultPreview;
      else call.errorCode = event.error.code;
      break;
    }

    case "tool-call-ignored":
      s.toolCalls.unshift({
        id: event.id,
        slug: event.slug,
        startedAt: new Date().toISOString(),
        argsPreview: undefined,
        ignoredReason: event.reason,
      });
      if (s.toolCalls.length > MAX_TOOL_CALLS) s.toolCalls.length = MAX_TOOL_CALLS;
      break;

    case "bulk-job-started":
      s.jobs.set(event.jobId, {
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
      });
      break;

    case "bulk-job-progress": {
      const job = s.jobs.get(event.jobId);
      if (!job) return;
      job.completed = event.completed;
      job.failed = event.failed;
      job.skipped = event.skipped;
      job.total = event.total;
      break;
    }

    case "bulk-job-canary-waiting": {
      const job = s.jobs.get(event.jobId);
      if (!job) return;
      job.status = "pending_confirmation";
      job.previewRows = event.previewRows;
      break;
    }

    case "bulk-job-artifact":
      s.artifacts.unshift({
        jobId: event.jobId,
        type: event.artifact.type,
        name: event.artifact.name,
        url: event.artifact.url,
        externalId: event.artifact.externalId,
        createdAt: new Date().toISOString(),
      });
      break;

    case "bulk-job-complete": {
      const job = s.jobs.get(event.jobId);
      if (!job) return;
      job.status = event.status;
      job.summary = event.summary;
      job.rowsCollected = event.rowsCollected;
      if (event.skipped != null) job.skipped = event.skipped;
      if (event.failed != null) job.failed = event.failed;
      job.errorSamples = event.errorSamples;
      break;
    }

    default:
      // Other events (text-delta, expand-tools, done) are UI-only or not
      // projected into server state.
      break;
  }
}
