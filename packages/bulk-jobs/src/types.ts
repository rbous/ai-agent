import type { ExecError } from "@mini-rube/executor";

/** Output row — a flat dictionary the sink turns into a row or array element. */
export type Row = Record<string, unknown>;

export type Safety = "read" | "write" | "destructive";

export type Artifact = {
  type: "sheet" | "file";
  name: string;
  externalId?: string;
  url?: string;
  toolkit?: string;
  metadata?: Record<string, unknown>;
};

export type JobErrorEntry = {
  itemId?: string;
  message: string;
};

export type JobStatus =
  | "running"
  | "pending_confirmation"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * Spec the caller hands to startJob. Source/reader/transform/sink are
 * declarative descriptors — the runner wires concrete implementations in
 * runner.ts based on these fields.
 */
export type SkipCondition = {
  field: string;
  /** exists/absent test presence; eq/contains/gte/lte compare value. */
  op: "exists" | "absent" | "eq" | "contains" | "gte" | "lte";
  value?: unknown;
};

export type JobSpec = {
  title: string;
  userId: string;
  source: {
    toolSlug: string;
    args: Record<string, unknown>;
    pagination?: "auto" | "none";
    /** Pagination cap; runner default = 50. */
    maxPages?: number;
    /**
     * Structural skip conditions evaluated against each raw source item
     * before the reader/transform runs. Items matching ANY condition are
     * counted as skipped (not failed). Free — no LLM cost.
     */
    skipIf?: SkipCondition[];
  };
  /**
   * Per-item read step. If `readToolSlug` is absent, the raw item is passed
   * through to transform.
   */
  perItem?: {
    readToolSlug?: string;
    /**
     * Semantic keep/skip criterion evaluated by a worker LLM per item.
     * Items that don't match are counted as skipped (not failed).
     * When paired with transformPrompt+outputSchema, a single LLM call
     * does both filter and extract. When alone, items that pass are
     * written as-is via passthrough.
     */
    filterPrompt?: string;
    transformPrompt?: string;
    /** field -> short description, e.g. { name: "string", university: "string" } */
    outputSchema?: Record<string, string>;
  };
  sink:
    | { mode: "collect" }
    | {
        /**
         * Generic row sink: the caller nominates ANY write tool and how to
         * shape its args. The runner has no provider knowledge — it calls
         * `appendToolSlug` with `{ ...appendArgsBase, [appendValuesField]: rows }`
         * once per batch. `headers` are the column strings AND the row keys.
         */
        mode: "append_rows";
        appendToolSlug: string;
        appendArgsBase: Record<string, unknown>;
        appendValuesField: string;
        headers: string[];
        /** For the UI artifact card. */
        destinationUrl?: string;
        destinationTitle?: string;
      };
  safety: { kind: Safety; requiresConfirmation: boolean };
  /** Cap derived from "last/first/top N" in the user message. */
  maxItems?: number;
};

/**
 * Observer callbacks the runner invokes as the job progresses. The caller
 * (server / state store) implements this to persist whatever they care
 * about. Tests pass spy callbacks. Runner is otherwise zero-coupled to
 * any state module.
 */
export type JobObserver = {
  onStatus?: (status: JobStatus) => void;
  onProgress?: (p: { completed: number; failed: number; skipped: number; total?: number }) => void;
  onPreview?: (rows: Row[]) => void;
  onArtifact?: (a: Artifact) => void;
  onError?: (e: JobErrorEntry) => void;
  /** Final terminal payload. Called exactly once, after the last status update. */
  onComplete?: (r: JobResult) => void;
};

export type JobResult = {
  status: JobStatus;
  total: number;
  completed: number;
  failed: number;
  /** Items that produced no row but were not errors (nothing to extract). */
  skipped: number;
  errors: JobErrorEntry[];
  /** Populated for collect-mode jobs. */
  rows?: Row[];
  /** Short human-readable summary, e.g. "542 collected rows; showing first 200". */
  summary?: string;
};

export type JobHandle = {
  id: string;
  cancel: () => void;
  /**
   * Approve the canary preview. No-op if the job isn't waiting on a canary.
   * Returns true if the resume was triggered.
   */
  confirmCanary: () => Promise<boolean>;
};

export type RunnerOptions = {
  /** Tuning knobs — sane defaults baked into runner.ts. */
  workerConcurrency?: number;
  batchRows?: number;
  canarySize?: number;
  collectRowLimit?: number;
  globalMaxItems?: number;
  /** When true, sink writes are routed through a logging wrapper. */
  dryRun?: boolean;
  /** After this many completed items, abort if zero have succeeded. */
  earlyAbortAfter?: number;
};

/** Re-export for sinks that need to surface upstream errors. */
export type { ExecError };
