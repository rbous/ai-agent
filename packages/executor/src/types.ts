export type ErrorCode =
  | "AUTH_EXPIRED"
  | "AUTH_MISSING"
  | "RATE_LIMITED"
  | "MISSING_REQUIRED_ARGUMENT"
  | "BAD_ARGUMENTS"
  | "TOOL_NOT_FOUND"
  | "UPSTREAM_ERROR"
  | "PAYLOAD_TOO_LARGE"
  | "TIMEOUT"
  | "UNKNOWN";

export type ExecError = {
  code: ErrorCode;
  message: string;
  /** True if the failure may resolve on its own (rate limit, upstream blip). */
  recoverable: boolean;
  /** Short hint the LLM caller can read to plan a recovery action. */
  hint?: string;
};

export type ExecMetadata = {
  durationMs: number;
  paginated?: boolean;
  pageCount?: number;
  itemCount?: number;
  retries?: number;
  /** True when pagination stopped because maxPages was hit, not because the source ran out. */
  truncated?: boolean;
  /** Set when pagination failed mid-stream — `data` holds the pages we did get. */
  partialError?: ExecError;
};

export type ExecOk = {
  ok: true;
  toolSlug: string;
  data: unknown;
  metadata: ExecMetadata;
};

export type ExecErr = {
  ok: false;
  toolSlug: string;
  error: ExecError;
  metadata: Pick<ExecMetadata, "durationMs" | "retries">;
};

export type ExecResult = ExecOk | ExecErr;

export type Safety = "read" | "write" | "destructive";

/**
 * Injectable safety lookup. The executor uses safety only to decide whether
 * to retry on transient errors (we never retry a write after the upstream
 * may have accepted it, except for explicit rate-limit responses).
 *
 * Default behaviour when no lookup is provided: treat as "write" — the
 * conservative choice.
 */
export type SafetyLookup = (slug: string) => Promise<Safety> | Safety;

export type ExecOptions = {
  paginate?: boolean;
  /** Hard cap on pages fetched before we return with `__truncated: true`. */
  maxPages?: number;
  /** Stop paginating once the merged inner array reaches this many items.
   *  Without it, callers that only need N items still pull the full maxPages,
   *  blowing memory and risking upstream payload limits. */
  maxItems?: number;
  signal?: AbortSignal;
  /** The tool's own JSON-schema param spec, passed through from the caller so
   *  the schema-driven payload reducer can inspect it without tool-router being
   *  a dependency of executor. */
  inputSchema?: unknown;
};

export type ExecInput = {
  toolSlug: string;
  userId: string;
  args: Record<string, unknown>;
  options?: ExecOptions;
};
