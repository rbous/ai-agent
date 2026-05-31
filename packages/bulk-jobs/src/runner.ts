import type { SafetyLookup } from "@mini-rube/executor";
import { fetchSource } from "./source";
import { pool } from "./pool";
import { shouldPauseForCanary } from "./canary";
import { identityReader, toolReadReader } from "./readers";
import { passthroughTransform, llmExtractTransform, llmFilterExtractTransform, type Transform } from "./transforms";
import {
  collectSink,
  toolAppendSink,
  dryRunSink,
  type Sink,
} from "./sinks";
import type {
  JobHandle,
  JobObserver,
  JobResult,
  JobSpec,
  Row,
  RunnerOptions,
  SkipCondition,
} from "./types";

const DEFAULTS = {
  workerConcurrency: 8,
  // Flush sooner so append sinks (e.g. Sheets) show visible progress early
  // instead of appearing empty for long-running jobs.
  batchRows: 10,
  canarySize: 3,
  collectRowLimit: 500,
  globalMaxItems: 10000,
  dryRun: false,
  /** After this many items, abort if NOTHING has succeeded. Cheap circuit
   *  breaker for "model picked the wrong read tool" — the user finds out on
   *  the next turn from a clean error message instead of N failed calls. */
  earlyAbortAfter: 10,
};

type ResolvedOpts = Required<RunnerOptions>;

let nextJobId = 1;
function newJobId(): string {
  return `job-${Date.now()}-${nextJobId++}`;
}

/**
 * Start a bulk job. Returns immediately with a handle; progress is delivered
 * via the observer callbacks. No state-store coupling, no module-level
 * registry — the handle and the observer are the entire public contract.
 */
export function startJob(args: {
  spec: JobSpec;
  observer?: JobObserver;
  options?: RunnerOptions;
  safetyLookup?: SafetyLookup;
}): JobHandle {
  const opts: ResolvedOpts = { ...DEFAULTS, ...(args.options ?? {}) };
  const id = newJobId();
  const controller = new AbortController();
  const observer = args.observer ?? {};

  // Internal handle state — the canary pathway can't be a continuation
  // because runJob has already returned by the time the user confirms.
  const ctx: JobCtx = {
    id,
    spec: args.spec,
    observer,
    options: opts,
    safetyLookup: args.safetyLookup,
    controller,
    pendingCanary: null,
  };

  // Defer to a microtask so the caller's synchronous frame (which captures
  // `handle.id` for its observer) completes before runJob's first emit fires.
  // Otherwise onStatus("running") runs inside this call, before the caller
  // knows the job id, and the "started" event is silently dropped.
  queueMicrotask(() => {
    void runJob(ctx).catch((err) => fail(ctx, err));
  });

  return {
    id,
    cancel: () => {
      // Abort and let the in-flight stage detect it. Emitting "cancelled"
      // here would race with the runner's natural completion path and
      // could be clobbered by a subsequent "failed" emission.
      controller.abort();
    },
    confirmCanary: async () => {
      if (!ctx.pendingCanary || ctx.controller.signal.aborted) return false;
      const { items } = ctx.pendingCanary;
      ctx.pendingCanary = null;
      emitStatus(ctx, "running");
      try {
        await processItems(ctx, items);
      } catch (err) {
        fail(ctx, err);
      }
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

type JobCtx = {
  id: string;
  spec: JobSpec;
  observer: JobObserver;
  options: ResolvedOpts;
  safetyLookup?: SafetyLookup;
  controller: AbortController;
  /** Items waiting for the user to approve the canary. */
  pendingCanary: { items: unknown[] } | null;
};

async function runJob(ctx: JobCtx): Promise<void> {
  emitStatus(ctx, "running");

  const source = await fetchSource({
    spec: ctx.spec,
    signal: ctx.controller.signal,
    safetyLookup: ctx.safetyLookup,
    maxItems: effectiveCap(ctx.spec.maxItems, ctx.options.globalMaxItems),
  });
  if (!source.ok) {
    const status = ctx.controller.signal.aborted ? "cancelled" : "failed";
    return finish(ctx, {
      status,
      total: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      errors: status === "failed" ? [{ message: source.errorMessage }] : [],
    });
  }

  const items = applyCaps(source.items, ctx.spec.maxItems, ctx.options.globalMaxItems, ctx.id);
  if (items.length === 0) {
    return finish(ctx, { status: "completed", total: 0, completed: 0, failed: 0, skipped: 0, errors: [] });
  }

  ctx.observer.onProgress?.({ completed: 0, failed: 0, skipped: 0, total: items.length });

  if (
    shouldPauseForCanary({
      spec: ctx.spec,
      itemCount: items.length,
      canarySize: ctx.options.canarySize,
      dryRun: ctx.options.dryRun,
    })
  ) {
    const preview = await runCanary(ctx, items);
    ctx.observer.onPreview?.(preview);
    ctx.pendingCanary = { items };
    emitStatus(ctx, "pending_confirmation");
    return;
  }

  await processItems(ctx, items);
}

/**
 * Run the first N items through reader + transform without opening the sink,
 * so the user sees concrete rows before we commit any writes.
 */
async function runCanary(ctx: JobCtx, items: unknown[]): Promise<Row[]> {
  const reader = buildReader(ctx);
  const transform = buildTransform(ctx);
  const out: Row[] = [];

  for (let i = 0; i < ctx.options.canarySize && i < items.length; i++) {
    if (ctx.controller.signal.aborted) break;
    const outcome = await processOne(items[i], reader, transform, ctx);
    if (outcome.kind === "ok") out.push(outcome.row);
  }
  return out;
}

async function processItems(ctx: JobCtx, items: unknown[]): Promise<void> {
  const reader = buildReader(ctx);
  const transform = buildTransform(ctx);
  const sink = buildSink(ctx);

  const openResult = await sink.open();
  if (openResult.artifact) ctx.observer.onArtifact?.(openResult.artifact);

  let completed = 0;
  let failed = 0;
  let skipped = 0;
  let successful = 0;
  let earlyAborted = false;
  const errors: JobResult["errors"] = [];
  let buffer: Row[] = [];

  const flush = async () => {
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    await sink.appendRows(batch);
  };

  await pool(
    items,
    ctx.options.workerConcurrency,
    async (item, index) => {
      if (ctx.controller.signal.aborted) return;
      const outcome = await processOne(item, reader, transform, ctx);
      if (outcome.kind === "ok") {
        successful++;
        buffer.push(outcome.row);
        if (buffer.length >= ctx.options.batchRows) await flush();
      } else if (outcome.kind === "skip") {
        skipped++;
      } else {
        failed++;
        const entry = { itemId: String(index), message: outcome.reason };
        errors.push(entry);
        ctx.observer.onError?.(entry);
      }
      completed++;
      if (completed % 10 === 0 || completed === items.length) {
        ctx.observer.onProgress?.({ completed, failed, skipped, total: items.length });
      }
      // Circuit breaker: if we've burned the first N items and not a single
      // one succeeded, the per-item config is wrong (wrong read tool, bad
      // args, ...). Bail now and let the caller surface the failure modes
      // rather than fan out across the remaining items.
      if (
        successful === 0 &&
        completed >= ctx.options.earlyAbortAfter &&
        completed < items.length &&
        !ctx.controller.signal.aborted
      ) {
        earlyAborted = true;
        ctx.controller.abort();
      }
    },
    (_, index, err) => {
      failed++;
      const entry = {
        itemId: String(index),
        message: err instanceof Error ? err.message : String(err),
      };
      errors.push(entry);
      ctx.observer.onError?.(entry);
    }
  );

  await flush();
  const closeResult = await sink.close();

  const status: JobResult["status"] = earlyAborted
    ? "failed"
    : ctx.controller.signal.aborted
      ? "cancelled"
      : "completed";
  const finalErrors =
    earlyAborted && errors.length > 0
      ? [
          {
            message: `Aborted after ${completed} item(s) — zero succeeded. First error: ${errors[0]!.message}`,
          },
          ...errors,
        ]
      : errors;

  return finish(ctx, {
    status,
    total: items.length,
    completed,
    failed,
    skipped,
    errors: finalErrors,
    rows: closeResult.rows,
    summary: closeResult.summary,
  });
}

type ItemOutcome =
  | { kind: "ok"; row: Row }
  | { kind: "skip"; reason: string }
  | { kind: "fail"; reason: string };

/**
 * Per-item: reader → transform. A read error is a hard failure (counted +
 * reason recorded); a transform that yields no row is a skip (the item simply
 * had nothing to extract), not an error — so the two are reported separately.
 */
async function processOne(
  item: unknown,
  reader: ReturnType<typeof buildReader>,
  transform: Transform,
  ctx: JobCtx
): Promise<ItemOutcome> {
  const skipReason = evalSkipConditions(item, ctx.spec.source.skipIf);
  if (skipReason) return { kind: "skip", reason: skipReason };

  const read = await reader(item, {
    userId: ctx.spec.userId,
    signal: ctx.controller.signal,
  });
  if (!read.ok) return { kind: "fail", reason: read.error };
  const row = await transform(read.content);
  if (!row) return { kind: "skip", reason: "no fields extracted" };
  return { kind: "ok", row };
}

function evalSkipConditions(item: unknown, conditions: SkipCondition[] | undefined): string | null {
  if (!conditions || conditions.length === 0) return null;
  const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
  for (const c of conditions) {
    const val = obj[c.field];
    const present = val !== undefined && val !== null;
    switch (c.op) {
      case "exists":   if (present) return `field "${c.field}" exists`; break;
      case "absent":   if (!present) return `field "${c.field}" is absent`; break;
      case "eq":       if (val === c.value) return `field "${c.field}" equals ${JSON.stringify(c.value)}`; break;
      case "contains": if (typeof val === "string" && val.includes(String(c.value))) return `field "${c.field}" contains ${JSON.stringify(c.value)}`; break;
      case "gte":      if (typeof val === "number" && val >= Number(c.value)) return `field "${c.field}" >= ${c.value}`; break;
      case "lte":      if (typeof val === "number" && val <= Number(c.value)) return `field "${c.field}" <= ${c.value}`; break;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// pipeline assembly
// ---------------------------------------------------------------------------

function buildReader(ctx: JobCtx) {
  const slug = ctx.spec.perItem?.readToolSlug;
  if (!slug) return identityReader;
  return toolReadReader({ toolSlug: slug, safetyLookup: ctx.safetyLookup });
}

function buildTransform(ctx: JobCtx): Transform {
  const per = ctx.spec.perItem;
  if (per?.filterPrompt) {
    return llmFilterExtractTransform({
      filterPrompt: per.filterPrompt,
      transformPrompt: per.transformPrompt,
      outputSchema: per.outputSchema,
    });
  }
  if (per?.transformPrompt && per.outputSchema) {
    return llmExtractTransform({
      transformPrompt: per.transformPrompt,
      outputSchema: per.outputSchema,
    });
  }
  return passthroughTransform;
}

function buildSink(ctx: JobCtx): Sink {
  const raw = innerSink(ctx);
  return ctx.options.dryRun ? dryRunSink(raw, ctx.spec.sink.mode) : raw;
}

function innerSink(ctx: JobCtx): Sink {
  const sink = ctx.spec.sink;
  if (sink.mode === "collect") {
    return collectSink(ctx.options.collectRowLimit);
  }
  return toolAppendSink({
    appendToolSlug: sink.appendToolSlug,
    appendArgsBase: sink.appendArgsBase,
    appendValuesField: sink.appendValuesField,
    headers: sink.headers,
    destinationUrl: sink.destinationUrl,
    destinationTitle: sink.destinationTitle,
    jobId: ctx.id,
    sourceSlug: ctx.spec.source.toolSlug,
    userId: ctx.spec.userId,
    signal: ctx.controller.signal,
    safetyLookup: ctx.safetyLookup,
  });
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/**
 * Effective cap = min(user-requested N, global safety cap). The user's
 * explicit "last 100" wins over the global; the global is the runaway-job
 * guard for prompts without an explicit count.
 */
function applyCaps(
  items: unknown[],
  userMax: number | undefined,
  globalMax: number,
  jobId: string
): unknown[] {
  const cap = effectiveCap(userMax, globalMax);
  if (items.length > cap) {
    console.warn(
      `[bulk-jobs] ${jobId} source returned ${items.length}, capping at ${cap} (user=${userMax ?? "n/a"} global=${globalMax})`
    );
    return items.slice(0, cap);
  }
  return items;
}

function effectiveCap(userMax: number | undefined, globalMax: number): number {
  return typeof userMax === "number" && userMax > 0 ? Math.min(userMax, globalMax) : globalMax;
}

function emitStatus(ctx: JobCtx, status: JobResult["status"]): void {
  ctx.observer.onStatus?.(status);
}

function finish(ctx: JobCtx, result: JobResult): void {
  emitStatus(ctx, result.status);
  ctx.observer.onComplete?.(result);
}

function fail(ctx: JobCtx, err: unknown): void {
  finish(ctx, {
    status: "failed",
    total: 0,
    completed: 0,
    failed: 0,
    skipped: 0,
    errors: [{ message: err instanceof Error ? err.message : String(err) }],
  });
}
