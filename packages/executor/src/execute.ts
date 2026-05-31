import { rawExecute } from "@mini-rube/composio";
import { classifyError, dumpRawError } from "./errors";
import { PAGINATORS, getInnerArray, mergePages } from "./paginators";
import { reduceArgsBySchema } from "./reducers";
import { sleep } from "./sleep";
import type {
  ExecError,
  ExecInput,
  ExecResult,
  Safety,
  SafetyLookup,
} from "./types";

const DEFAULT_MAX_PAGES = 10;
const RETRY_DELAYS_MS = [500, 2000];

// Common per-page-size arg names across toolkits. Used only to shrink a page
// that 413s — this is a pagination concern, not toolkit-specific routing, so
// it stays here rather than in a paginator adapter (which can't match until it
// has a successful response to inspect).
const PAGE_SIZE_KEYS = [
  "max_results", "maxResults", "limit", "per_page", "perPage", "page_size", "pageSize",
];
const PAGE_SIZE_FLOOR = 5;

function pageSizeEntry(args: Record<string, unknown>): { key: string; value: number } | null {
  for (const k of PAGE_SIZE_KEYS) {
    const v = args[k];
    if (typeof v === "number" && v > 0) return { key: k, value: v };
  }
  return null;
}

const defaultSafetyLookup: SafetyLookup = () => "write";

type CallOnceResult =
  | { ok: true; data: unknown }
  | { ok: false; error: ExecError };

/**
 * Single call with classified-error + retry. Idempotency-aware: a write that
 * fails with anything other than RATE_LIMITED is NOT retried (Composio may
 * have accepted the request before throwing, retrying could double-write).
 */
async function callOnce(
  toolSlug: string,
  userId: string,
  args: Record<string, unknown>,
  isWrite: boolean,
  signal: AbortSignal | undefined,
  onRetry: () => void
): Promise<CallOnceResult> {
  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      return { ok: false, error: { code: "TIMEOUT", message: "aborted", recoverable: false } };
    }
    try {
      const data = await rawExecute(toolSlug, userId, args);
      // Composio resolves with `{ successful: false, error }` for upstream
      // failures (bad range, missing scope, invalid id, ...) instead of
      // throwing. Treat that as an error so classify/retry/error-reporting
      // all behave like a real failure — otherwise writes silently no-op
      // and the runner counts them as successes.
      if (data && typeof data === "object" && (data as { successful?: boolean }).successful === false) {
        const raw = (data as { error?: unknown }).error;
        const message =
          typeof raw === "string"
            ? raw
            : raw == null
              ? "composio reported successful=false"
              : (() => {
                  try {
                    return JSON.stringify(raw);
                  } catch {
                    return String(raw);
                  }
                })();
        throw new Error(message);
      }
      return { ok: true, data };
    } catch (err) {
      dumpRawError(toolSlug, err);
      const error = classifyError(err, toolSlug);
      const transient =
        error.recoverable &&
        (error.code === "RATE_LIMITED" ||
          error.code === "UPSTREAM_ERROR" ||
          error.code === "TIMEOUT");

      // Never retry a write past a rate-limit response — see comment above.
      if (transient && isWrite && error.code !== "RATE_LIMITED") {
        return { ok: false, error };
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (transient && delay !== undefined) {
        onRetry();
        attempt++;
        try {
          await sleep(delay, signal);
        } catch {
          // Abort during retry backoff — surface as a typed TIMEOUT rather
          // than letting "aborted" escape as an uncaught throw.
          return { ok: false, error: { code: "TIMEOUT", message: "aborted", recoverable: false } };
        }
        continue;
      }
      return { ok: false, error };
    }
  }
}

/**
 * Wrap `rawExecute` with: error classification, idempotency-aware retry,
 * optional automatic pagination across multi-page sources, and per-call
 * cancellation via AbortSignal.
 *
 * The optional `safetyLookup` is injected; it's the only thing the executor
 * needs from the catalog. Default is "treat as write" — the conservative
 * choice. Callers with access to @mini-rube/tool-router should pass a
 * lookup backed by the indexed catalog's safety classifier.
 */
export async function executeTool(
  input: ExecInput,
  safetyLookup: SafetyLookup = defaultSafetyLookup
): Promise<ExecResult> {
  const { toolSlug, userId, args, options } = input;
  const paginate = options?.paginate === true;
  const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGES;
  const maxItems = options?.maxItems;
  const signal = options?.signal;

  const t0 = performance.now();
  const safety: Safety = await safetyLookup(toolSlug);
  const isWrite = safety !== "read";

  let retries = 0;
  const bumpRetry = () => { retries++; };

  if (!paginate) {
    const r = await callOnce(toolSlug, userId, args, isWrite, signal, bumpRetry);
    const durationMs = Math.round(performance.now() - t0);
    return r.ok
      ? { ok: true, toolSlug, data: r.data, metadata: { durationMs, retries } }
      : { ok: false, toolSlug, error: r.error, metadata: { durationMs, retries } };
  }

  const pages: unknown[] = [];
  let currentArgs = args;
  let pageNum = (currentArgs.page as number | undefined) ?? 1;
  let truncated = false;
  let accumulatedItems = 0;

  for (let i = 0; i < maxPages; i++) {
    let r = await callOnce(toolSlug, userId, currentArgs, isWrite, signal, bumpRetry);

    // Deterministic 413 recovery, two stages. First the schema-driven reducer
    // inspects the tool's own JSON-schema param list and forces heavy per-item
    // content flags (verbose, include_payload, …) to false — preserving the
    // requested item count rather than shrinking it. This is toolkit-agnostic:
    // any future tool with a boolean flag matching the HEAVY pattern gets
    // recovery for free with no adapter code. Only when schema reduction is
    // exhausted (no matching flags, already false, schema absent) do we fall
    // back to halving the page size (lossy on count). Both are model-free;
    // without either, a source defaulting to a large full-payload page dies on
    // page 0.
    let reducedPayload = false;
    while (!r.ok && r.error.code === "PAYLOAD_TOO_LARGE") {
      if (!reducedPayload) {
        reducedPayload = true;
        const lighter = reduceArgsBySchema(options?.inputSchema, currentArgs);
        if (lighter) {
          currentArgs = lighter;
          bumpRetry();
          r = await callOnce(toolSlug, userId, currentArgs, isWrite, signal, bumpRetry);
          continue;
        }
      }
      const ps = pageSizeEntry(currentArgs);
      if (!ps || ps.value <= PAGE_SIZE_FLOOR) break;
      const shrunk = Math.max(PAGE_SIZE_FLOOR, Math.floor(ps.value / 2));
      if (shrunk === ps.value) break;
      currentArgs = { ...currentArgs, [ps.key]: shrunk };
      bumpRetry();
      r = await callOnce(toolSlug, userId, currentArgs, isWrite, signal, bumpRetry);
    }

    if (!r.ok) {
      const durationMs = Math.round(performance.now() - t0);
      if (pages.length === 0) {
        return { ok: false, toolSlug, error: r.error, metadata: { durationMs, retries } };
      }
      // Partial success: data holds the pages we got; flags live in metadata
      // so the payload shape stays clean.
      return {
        ok: true,
        toolSlug,
        data: mergePages(pages),
        metadata: {
          durationMs,
          paginated: true,
          pageCount: pages.length,
          retries,
          truncated: true,
          partialError: r.error,
        },
      };
    }

    pages.push(r.data);

    // Early-exit once we have enough items for the caller. Counts the inner
    // array on this page (cheap) rather than re-merging on every iteration.
    if (typeof maxItems === "number" && maxItems > 0) {
      const innerThis = getInnerArray(r.data);
      if (Array.isArray(innerThis)) {
        accumulatedItems += innerThis.length;
        if (accumulatedItems >= maxItems) break;
      }
    }

    const adapter = PAGINATORS.find((a) => a.matches(toolSlug, currentArgs, r.data));
    if (!adapter) break;
    const next = adapter.nextArgs(currentArgs, r.data, pageNum);
    if (!next) break;

    currentArgs = next;
    pageNum = (next.page as number | undefined) ?? pageNum + 1;
    if (i === maxPages - 1) truncated = true;
  }

  const merged = mergePages(pages);
  const durationMs = Math.round(performance.now() - t0);
  const inner = getInnerArray(merged);
  const itemCount = Array.isArray(inner) ? inner.length : undefined;

  return {
    ok: true,
    toolSlug,
    data: merged,
    metadata: {
      durationMs,
      paginated: pages.length > 1,
      pageCount: pages.length,
      itemCount,
      retries,
      ...(truncated ? { truncated: true } : {}),
    },
  };
}
