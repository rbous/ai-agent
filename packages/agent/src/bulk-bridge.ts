import { tool, jsonSchema } from "ai";
import { startJob, type JobHandle, type JobObserver, type JobResult, type JobSpec } from "@mini-rube/bulk-jobs";
import { getCatalog, ensureToolkitInCatalog } from "@mini-rube/tool-router";
import type { SafetyLookup } from "@mini-rube/executor";
import { compactToolInputSchema } from "./compact-schema";
import type { AgentEventHandler } from "./events";
import { detectUserRequestedCount } from "./input-heuristics";

const COLLECT_WAIT_MS = 180_000;
const APPEND_IMMEDIATE_RESULT_WAIT_MS = 5_000;

/**
 * The start_bulk_job AI SDK tool. Wraps the bulk-jobs package, forwards
 * JobObserver callbacks as AgentEvents, and (for collect-mode jobs) waits
 * synchronously up to 3 minutes for the job to finish so the agent can
 * summarize rows in the same turn. append_to_sheet jobs stay async after a
 * short grace window for immediate source/schema failures the model can fix.
 */
export function buildStartBulkJobTool(args: {
  userId: string;
  userText: string;
  emit: AgentEventHandler;
  safetyLookup?: SafetyLookup;
  routedSlugs?: string[];
  /** Lets the caller (server) stash the handle so cancel/confirm endpoints can find it. */
  onJobStarted?: (handle: JobHandle) => void;
  /** Per-job item ceiling; falls back to the runner default when undefined. */
  globalMaxItems?: number;
  /** Called after a collect-mode job completes so the caller can reset the turn timer. */
  onCollectComplete?: () => void;
  /** Returns true if a job is already running in this session. Blocks duplicate starts. */
  hasActiveJob?: () => boolean;
  /** The planner determined this turn must PERSIST rows to a sheet/table. When
   *  true, a collect-mode bulk job is rejected at the boundary — the agent must
   *  use sink.mode='append_rows'. Enforces the plan's decision deterministically
   *  instead of relying on the model to honor the cue. */
  requirePersist?: boolean;
}) {
  // Turn-scoped set of slugs we've already echoed schemas for. The first
  // time the model wires a given appendToolSlug, we run the auto-inspect
  // pre-flight and return the schema for confirmation. After that, the
  // model has the schema in its context and we let subsequent calls proceed.
  const inspectedSlugs = new Set<string>();
  return tool({
    description:
      "Start a background bulk job for tasks involving ALL items in a collection (every issue, all resumes, the last N emails, etc.). The backend paginates the source, optionally reads each item, optionally extracts structured fields with a worker LLM, then writes to a sink. Returns a jobId; UI shows live progress. Use this when the user wants 'all', 'every', 'each', or 'the last N'. Pick the sink by intent: sink.mode='collect' for in-chat results; sink.mode='append_rows' when the user wants results persisted to a sheet/database/table. Do NOT use for small tasks (1-10 items).\n\n" +
      "SOURCE SIZING:\n" +
      "  - For EMAILS, MESSAGES, FILES, and DOCUMENTS you MUST use a list-then-read shape, NEVER source+sink alone — EVEN IF the inspect sample appears to include body/content text (e.g. a 'messageText' field). The list tool can return that content, but requesting it for every item in one source call is exactly what exceeds the upstream payload limit (HTTP 413) at scale; a 2-3 item sample hides this. Use THREE parts:\n" +
      "      - source.toolSlug = the LIST/SEARCH tool with LIGHT args (ids + metadata only; do NOT set any include-body/include-payload/full-content flag in the source args).\n" +
      "      - perItem.readToolSlug = the GET-one-item-by-id tool that fetches a single item's full content (the runner calls it once per item).\n" +
      "      - perItem.transformPrompt + outputSchema = the fields to extract from each item.\n" +
      "  - For OTHER collections whose list response natively includes the fields you need (e.g. GitHub issues already carry title + body in the list), go source → transform → sink. Do NOT add a per-item read — it would re-fetch content you already have, one wasteful call per item.\n" +
      "  Build the right shape on the FIRST attempt — do not wait for a 413 to add the read step.\n\n" +
      "If the user asked to make/create/update/write/export a Google Sheet or spreadsheet, do NOT use sink.mode='collect'; use sink.mode='append_rows'. For sink.mode='append_rows', YOU wire the destination BEFORE calling this. The runner has no provider knowledge — it just calls the tool you nominate with rows merged in. Procedure:\n" +
      "(1) If the user wants a fresh destination, call its CREATE tool now and capture from the response: the destination id, the url (if present), AND the actual title of any inner container. Do not assume provider defaults; copy identifiers and titles from tool results. If the user named an existing destination, ask them for the id.\n" +
      "(2) Find the tool that APPENDS rows to that destination type and read its input schema.\n" +
      "(3) Set sink.appendToolSlug to that slug.\n" +
      "(4) Build sink.appendArgsBase with every arg the append tool needs to identify the destination. Pull values from the prior CREATE response. Leave OUT the rows array field itself.\n" +
      "(5) Set sink.appendValuesField to the arg key the tool expects the rows under.\n" +
      "(6) Set sink.headers to the literal column header strings. The runner uses these as the extracted-row field names automatically — don't pass perItem.outputSchema with different keys; it will be overwritten to match headers.\n" +
      "(7) Pass destinationUrl/destinationTitle for the UI artifact when you have them.",
    parameters: jsonSchema({
      type: "object",
      properties: {
        title: { type: "string" },
        source: {
          type: "object",
          properties: {
            toolSlug: { type: "string" },
            args: { type: "object", additionalProperties: true },
            pagination: { type: "string", enum: ["auto", "none"] },
            skipIf: {
              type: "array",
              description:
                "Structural skip conditions evaluated against each raw source item before reader/transform. Items matching ANY condition are counted as skipped (not failed), at zero LLM cost. " +
                "Use these when the source returns item types the user did not ask for. The planning round's inspect_source tool can reveal the actual item shapes so you can set these correctly.",
              items: {
                type: "object",
                properties: {
                  field: { type: "string", description: "Top-level field name on the raw item object." },
                  op: { type: "string", enum: ["exists", "absent", "eq", "contains", "gte", "lte"] },
                  value: { description: "Required for eq/contains/gte/lte; omit for exists/absent." },
                },
                required: ["field", "op"],
              },
            },
          },
          required: ["toolSlug", "args"],
        },
        perItem: {
          type: "object",
          properties: {
            readToolSlug: {
              type: "string",
              description:
                "GET-one-item-by-id tool, run once per source item. Set this whenever the source returns only ids/metadata, OR when each item's full content is large enough that fetching it in the source call would be too big (emails, documents, long records). The runner passes each source item's id to this tool to fetch its content before transform/extract.",
            },
            filterPrompt: {
              type: "string",
              description:
                "Semantic keep/skip criterion evaluated by a worker LLM per item. " +
                "Items that don't match are counted as skipped. " +
                "When paired with transformPrompt+outputSchema, filter and extract happen in one LLM call. " +
                "Example: 'emails that seem important or time-sensitive' or 'issues that describe a bug, not a feature request'.",
            },
            transformPrompt: { type: "string" },
            outputSchema: { type: "object", additionalProperties: { type: "string" } },
          },
        },
        sink: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["collect", "append_rows"] },
            appendToolSlug: { type: "string" },
            appendArgsBase: { type: "object", additionalProperties: true },
            appendValuesField: { type: "string" },
            headers: { type: "array", items: { type: "string" } },
            destinationUrl: { type: "string" },
            destinationTitle: { type: "string" },
          },
          required: ["mode"],
        },
        safety: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["read", "write", "destructive"] },
            requiresConfirmation: { type: "boolean" },
          },
          required: ["kind", "requiresConfirmation"],
        },
      },
      required: ["title", "source", "sink", "safety"],
    }),
    execute: async (rawInput: unknown) => {
      if (args.hasActiveJob?.()) {
        return {
          error: "A bulk job is already running in this session. Wait for it to complete before starting another one.",
        };
      }
      const spec = applyInputHeuristics(rawInput as JobSpec, args.userText, args.userId);

      // Enforce the planner's persist decision at the boundary. The user asked
      // to write results to a sheet/table; a collect-in-chat job would leave the
      // destination empty. Reject it and tell the agent to persist instead —
      // deterministic, so the model can't quietly downgrade to collect.
      if (args.requirePersist && spec.sink.mode !== "append_rows") {
        return {
          error:
            `This task must PERSIST results to the sheet/table (the planner set sinkMode=persist), but sink.mode was '${spec.sink.mode}'. Do NOT collect in chat and do NOT defer creation to a later step. Re-call start_bulk_job now with sink.mode='append_rows': if you haven't created the destination yet, call its CREATE tool first, then set appendToolSlug, appendArgsBase (destination id from the create response), appendValuesField, and headers.`,
          requiredSinkMode: "append_rows",
        };
      }

      const needsExpand = requireToolsInRoutedSet(spec, args.routedSlugs ?? []);
      if (needsExpand) return needsExpand;
      await forceResolveMissingSlugs(spec, args.emit, args.userText);

      const missingSourceSlug = await validateSourceToolSlugExists(spec);
      if (missingSourceSlug) return missingSourceSlug;

      // Two-stage pre-flight, both auto-run by the router — no AI-callable
      // inspect tool. First stage: the FIRST time the model wires a given
      // appendToolSlug this turn, return the tool's schema + the args it
      // proposed and ask it to confirm/repair. Second stage (on retry or if
      // schema isn't found): the standard required-field validator.
      if (spec.sink.mode === "append_rows") {
        const readWarning = await suggestDocumentReadTool(spec);
        if (readWarning) {
          args.emit({
            type: "attempt-log",
            phase: "plan",
            message: readWarning.message,
            data: readWarning.data,
          });
        }
        const missingSlug = await validateAppendToolSlugExists(spec);
        if (missingSlug) return missingSlug;
        const slug = spec.sink.appendToolSlug;
        if (!inspectedSlugs.has(slug)) {
          inspectedSlugs.add(slug);
          const inspection = await buildAppendInspection(spec);
          if (inspection) return inspection;
        }
        const problem = await validateAppendArgs(spec);
        if (problem) return problem;
      }

      // Capture the job id via a deferred reference so observer callbacks
      // (which fire after startJob returns) can read it. No module state.
      const idRef: { current: string } = { current: "" };
      const finalPromise = new Promise<JobResult>((resolve) => {
        const observer = buildObserver(idRef, spec, args.emit, resolve);
        const handle = startJob({
          spec,
          observer,
          safetyLookup: args.safetyLookup,
          options: args.globalMaxItems ? { globalMaxItems: args.globalMaxItems } : undefined,
        });
        idRef.current = handle.id;
        args.onJobStarted?.(handle);
      });

      if (spec.sink.mode === "collect") {
        const result = await withTimeout(finalPromise, COLLECT_WAIT_MS);
        if (result) {
          args.onCollectComplete?.();
          return buildCollectModelReturn(idRef.current, result);
        }
        return buildAsyncFallback(idRef.current);
      }

      const immediateResult = await withTimeout(finalPromise, APPEND_IMMEDIATE_RESULT_WAIT_MS);
      if (immediateResult) return buildAppendModelReturn(idRef.current, immediateResult);

      return {
        jobId: idRef.current,
        status: "queued",
        itemsProcessed: 0,
        rows: [],
        instruction:
          "The job is QUEUED, not finished. You have ZERO rows / results / items right now. Your reply MUST be exactly one short sentence acknowledging that the job started. DO NOT list any items. DO NOT summarize any items. DO NOT invent example items. DO NOT continue with any further analysis in this turn.",
      };
    },
  });
}

function requireToolsInRoutedSet(spec: JobSpec, routedSlugs: string[]): unknown | null {
  const routed = new Set(routedSlugs);
  if (!routed.has(spec.source.toolSlug)) {
    return {
      error: `start_bulk_job blocked: source.toolSlug '${spec.source.toolSlug}' is not in the current routed tools set.`,
      missingToolSlug: spec.source.toolSlug,
      expandQuery: `list/search issues for repository`,
      instruction:
        "Call expand_tools with the expandQuery (or a more specific equivalent), then re-call start_bulk_job with a source.toolSlug chosen from the newly added real tools.",
    };
  }
  if (spec.sink.mode === "append_rows" && !routed.has(spec.sink.appendToolSlug)) {
    const alreadyRoutedAlternatives = routedSlugs.filter((s) =>
      /append|values|row|insert|write/i.test(s)
    ).slice(0, 6);
    return {
      error: `start_bulk_job blocked: appendToolSlug '${spec.sink.appendToolSlug}' is not in the current routed tools set.`,
      missingToolSlug: spec.sink.appendToolSlug,
      alreadyRoutedAlternatives,
      expandQuery: `append rows to spreadsheet`,
      instruction:
        alreadyRoutedAlternatives.length > 0
          ? `One of alreadyRoutedAlternatives is likely the correct append tool — use that slug directly instead of '${spec.sink.appendToolSlug}'. Only call expand_tools if none of the alternatives fit.`
          : "Call expand_tools with the expandQuery (or a more specific equivalent), then re-call start_bulk_job with appendToolSlug chosen from the newly added real tools.",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// argument shaping
// ---------------------------------------------------------------------------

/**
 * Inject deterministic facts from the user's message that the model often
 * drops. Toolkit-specific shaping (Gmail payload size, Drive folder
 * scoping) lives here, not in the bulk-jobs runner — those are agent
 * assumptions, not pipeline invariants.
 */
function applyInputHeuristics(input: JobSpec, userText: string, userId: string): JobSpec {
  const spec: JobSpec = { ...input, userId, source: { ...input.source } };

  const requestedCount = detectUserRequestedCount(userText);
  if (requestedCount && !spec.maxItems) spec.maxItems = requestedCount;

  if (spec.source.pagination !== "auto") {
    spec.source = { ...spec.source, pagination: "auto" };
  }

  // Row sinks write each row by looking up row[header]. The worker LLM emits
  // row keys from perItem.outputSchema, so those keys MUST equal the headers
  // or every cell lands empty. Force the extraction schema to be keyed by
  // headers verbatim, and synthesize a transform prompt if the model didn't
  // supply one — extraction is mandatory for a row sink to produce real data.
  if (spec.sink.mode === "append_rows" && spec.sink.headers.length > 0) {
    const headers = spec.sink.headers;
    const prev = spec.perItem?.outputSchema ?? {};
    const byNorm = new Map(Object.entries(prev).map(([k, v]) => [normalizeKey(k), v]));
    const aligned: Record<string, string> = {};
    for (const h of headers) {
      aligned[h] = byNorm.get(normalizeKey(h)) ?? `the ${h} for this item`;
    }
    const transformPrompt =
      spec.perItem?.transformPrompt ??
      `Extract one value per column from the source item. The output keys are the column headers verbatim: ${headers.map((h) => `"${h}"`).join(", ")}.`;
    spec.perItem = {
      ...(spec.perItem ?? {}),
      transformPrompt,
      outputSchema: aligned,
    };
  }

  return spec;
}

/** Casing/spacing/punctuation-insensitive key for matching row keys to columns. */
export function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// ---------------------------------------------------------------------------
// observer
// ---------------------------------------------------------------------------

function buildObserver(
  idRef: { current: string },
  spec: JobSpec,
  emit: AgentEventHandler,
  resolveFinal: (r: JobResult) => void
): JobObserver {
  return {
    onStatus: (status) => {
      if (status === "running" && idRef.current) {
        const sink = spec.sink;
        emit({
          type: "bulk-job-started",
          jobId: idRef.current,
          sourceSlug: spec.source.toolSlug,
          sinkMode: sink.mode,
          appendToolSlug: sink.mode === "append_rows" ? sink.appendToolSlug : undefined,
          appendArgsBase: sink.mode === "append_rows" ? sink.appendArgsBase : undefined,
          appendValuesField: sink.mode === "append_rows" ? sink.appendValuesField : undefined,
          destinationTitle: sink.mode === "append_rows" ? sink.destinationTitle : undefined,
          readSlug: spec.perItem?.readToolSlug,
          hasTransform: !!spec.perItem?.transformPrompt,
        });
      }
    },
    onProgress: (p) => {
      emit({
        type: "bulk-job-progress",
        jobId: idRef.current,
        completed: p.completed,
        failed: p.failed,
        skipped: p.skipped,
        total: p.total,
      });
    },
    onPreview: (rows) => {
      emit({ type: "bulk-job-canary-waiting", jobId: idRef.current, previewRows: rows });
    },
    onArtifact: (a) => {
      emit({
        type: "bulk-job-artifact",
        jobId: idRef.current,
        artifact: { type: a.type, name: a.name, url: a.url, externalId: a.externalId },
      });
    },
    onComplete: (result) => {
      const terminal =
        result.status === "completed" || result.status === "failed" || result.status === "cancelled"
          ? result.status
          : "completed";
      emit({
        type: "bulk-job-complete",
        jobId: idRef.current,
        status: terminal,
        rowsCollected: result.rows?.length,
        skipped: result.skipped,
        failed: result.failed,
        errorSamples: result.errors.slice(0, 5).map((e) => e.message),
        summary: result.summary,
      });
      resolveFinal(result);
    },
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    p.then((v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    });
  });
}

const COLLECT_MODEL_ROW_LIMIT = 50;
const COLLECT_FIELD_VALUE_CAP = 300;

function buildCollectModelReturn(jobId: string, result: JobResult) {
  if (result.status === "completed") {
    const allRows = result.rows ?? [];
    const capped = allRows.slice(0, COLLECT_MODEL_ROW_LIMIT).map(truncateRowValues);
    const truncatedNote =
      allRows.length > COLLECT_MODEL_ROW_LIMIT
        ? ` Only the first ${COLLECT_MODEL_ROW_LIMIT} of ${allRows.length} rows are shown here; the rest exist but are not in this payload.`
        : "";
    return {
      jobId,
      status: "completed" as const,
      itemsProcessed: result.completed,
      totalRows: allRows.length,
      rows: capped,
      instruction:
        `The job completed with ${allRows.length} rows.${truncatedNote} Summarize what the user asked for using ONLY the rows provided — do not invent items. Keep the reply focused; do not dump all rows verbatim.`,
    };
  }
  if (result.status === "failed" || result.status === "cancelled") {
    return {
      jobId,
      status: result.status,
      errors: result.errors,
      instruction: `The job ${result.status}. Tell the user briefly that it failed and quote the first error message. Do not invent results.`,
    };
  }
  return buildAsyncFallback(jobId);
}

function buildAppendModelReturn(jobId: string, result: JobResult) {
  if (result.status === "completed") {
    return {
      jobId,
      status: "completed" as const,
      itemsProcessed: result.completed,
      failed: result.failed,
      skipped: result.skipped,
      instruction:
        "The append bulk job completed. Tell the user briefly that the destination was updated; do not invent rows or details not present in the job result.",
    };
  }
  if (result.status === "failed" || result.status === "cancelled") {
    return {
      jobId,
      status: result.status,
      errors: result.errors,
      instruction:
        "The append bulk job failed before it could run in the background. Read the first error. If the error is caused by invalid tool arguments, fix the arguments and call start_bulk_job again now in this same turn. If you cannot fix it from the error, complete the turn by telling the user the exact error and what input is needed. Do not claim the job is queued or completed.",
    };
  }
  return buildAsyncFallback(jobId);
}

/**
 * Auto-inspect step: on the FIRST start_bulk_job call this turn for a given
 * appendToolSlug, hand the model back the tool's actual description + input
 * schema + the args it proposed, and ask it to confirm. If the model is
 * happy, the next call goes through (slug is now in inspectedSlugs); if
 * not, it picks a different tool and we inspect that one. No HTTP — looks
 * up the in-memory catalog. Returns `null` if the slug isn't found (we
 * skip the inspection and let validateAppendArgs handle the missing-fields
 * case generically).
 */
async function buildAppendInspection(spec: JobSpec): Promise<unknown | null> {
  if (spec.sink.mode !== "append_rows") return null;
  const sink = spec.sink;

  let catalog;
  try {
    catalog = await getCatalog();
  } catch {
    return null;
  }
  const t = catalog.find((c) => c.slug === sink.appendToolSlug);
  if (!t) return null;

  const params = (t.inputParameters as {
    required?: unknown;
    properties?: Record<string, unknown>;
  } | null) ?? {};
  const requiredFields = Array.isArray(params.required)
    ? params.required.filter((k): k is string => typeof k === "string")
    : [];

  // Tight payload only — no raw schema dump. Description + required field
  // NAMES is enough for the LLM to decide "is this the right tool?". If it
  // is, the second call hits validateAppendArgs which surfaces the compact
  // schema only on actual missing-field failures.
  const description = (t.description ?? "").slice(0, 400);
  return {
    stage: "inspect-append-tool" as const,
    chosenSlug: sink.appendToolSlug,
    description,
    requiredFields,
    proposedAppendArgsBase: sink.appendArgsBase,
    proposedAppendValuesField: sink.appendValuesField,
    instruction:
      "Auto-inspect (not an error, job not started). Verify the chosen tool fits the user's intent. If wrong tool, change appendToolSlug and call start_bulk_job again. If right tool, ensure proposedAppendArgsBase has every requiredFields entry with values from the prior CREATE response, then call start_bulk_job again; the second call runs the job.",
  };
}

/**
 * Guardrail: never start a row-append job with a non-existent tool slug.
 * Prevents hallucinated append slugs from reaching the runner.
 */
async function validateAppendToolSlugExists(spec: JobSpec): Promise<unknown | null> {
  if (spec.sink.mode !== "append_rows") return null;
  const sink = spec.sink;
  let catalog;
  try {
    catalog = await getCatalog();
  } catch {
    return null;
  }
  const exists = catalog.some((t) => t.slug === sink.appendToolSlug);
  if (exists) return null;
  const suggestions = catalog
    .filter((t) => t.safety !== "destructive")
    .filter((t) => /append|add|insert|update|values|row|sheet/i.test(`${t.slug} ${t.description ?? ""}`))
    .map((t) => t.slug)
    .slice(0, 30);
  return {
    error: `start_bulk_job rejected: appendToolSlug '${sink.appendToolSlug}' is not in the live catalog.`,
    missingToolSlug: sink.appendToolSlug,
    suggestions,
    instruction:
      "Pick appendToolSlug from real catalog slugs only. Call inspect_tool_catalog and/or expand_tools to find the correct write tool, then re-call start_bulk_job.",
  };
}

/**
 * Soft guidance for file-list extraction jobs: prefer a file-content read
 * step before transform. Returns a warning payload; never blocks execution.
 */
async function suggestDocumentReadTool(
  spec: JobSpec
): Promise<{ message: string; data: unknown } | null> {
  if (spec.sink.mode !== "append_rows") return null;
  const sourceLooksLikeFileList = /LIST.*FILE|SEARCH.*FILE|DRIVE/i.test(spec.source.toolSlug);
  const transformNeedsContent = !!spec.perItem?.transformPrompt || !!spec.perItem?.outputSchema;
  if (!sourceLooksLikeFileList || !transformNeedsContent) return null;

  const readSlug = spec.perItem?.readToolSlug;
  if (!readSlug) {
    return {
      message:
        "Document extraction usually needs perItem.readToolSlug set to a DOWNLOAD_* or READ_* file-content tool.",
      data: { sourceToolSlug: spec.source.toolSlug },
    };
  }

  const catalog = await getCatalog();
  const readTool = catalog.find((t) => t.slug === readSlug);
  if (!readTool) {
    return {
      message: `readToolSlug '${readSlug}' is not in the live catalog; extraction may produce empty rows.`,
      data: { readToolSlug: readSlug },
    };
  }

  const readText = `${readTool.slug} ${readTool.description ?? ""}`.toLowerCase();
  const contentRead = /(download|read).*(file|content|document|media)|get.*(content|file)/.test(readText);
  if (contentRead) return null;

  return {
    message:
      `readToolSlug '${readSlug}' looks metadata-oriented; for document extraction, DOWNLOAD_* or READ_* is usually better.`,
    data: { readToolSlug: readSlug, sourceToolSlug: spec.source.toolSlug },
  };
}

/**
 * Generic pre-flight: ensure `appendArgsBase` covers every field the append
 * tool requires (minus `appendValuesField`, which the runner injects per
 * batch). Returns a model-readable error if anything is missing, including
 * the tool's own properties block so the model can fill in the right value
 * without guessing the field name or type. Toolkit-agnostic.
 */
async function validateAppendArgs(spec: JobSpec): Promise<unknown | null> {
  if (spec.sink.mode !== "append_rows") return null;
  const sink = spec.sink;

  // Use the in-memory catalog (built at boot, memoized) — never reach out to
  // Composio over HTTP from inside the model's tool execute path.
  let catalog;
  try {
    catalog = await getCatalog();
  } catch {
    return null;
  }
  const t = catalog.find((c) => c.slug === sink.appendToolSlug);
  const params = t?.inputParameters as
    | { required?: unknown; properties?: Record<string, unknown> }
    | undefined;
  if (!params) return null;

  const required = Array.isArray(params.required)
    ? params.required.filter((k): k is string => typeof k === "string")
    : [];
  if (required.length === 0) return null;

  const present = new Set(Object.keys(sink.appendArgsBase ?? {}));
  const injected = sink.appendValuesField;
  const missing = required.filter((k) => k !== injected && !present.has(k));
  if (missing.length === 0) return null;

  // Compact the schema, then narrow to ONLY the missing-field entries — the
  // model doesn't need the whole properties block again. Keeps payload tiny.
  const compactFull = compactToolInputSchema(t!.inputParameters);
  const compactProps = (compactFull.properties as Record<string, unknown> | undefined) ?? {};
  const missingSchema: Record<string, unknown> = {};
  for (const k of missing) {
    if (k in compactProps) missingSchema[k] = compactProps[k];
  }

  return {
    error: `start_bulk_job rejected: appendArgsBase for ${sink.appendToolSlug} is missing required field(s): ${missing.join(", ")}.`,
    missingFields: missing,
    toolSlug: sink.appendToolSlug,
    missingFieldSchemas: missingSchema,
    instruction:
      "Re-call start_bulk_job with appendArgsBase extended to include the missing field(s). Use concrete values from prior tool results, not invented defaults. Do not retry with the same args.",
  };
}

function truncateRowValues(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k,
      typeof v === "string" && v.length > COLLECT_FIELD_VALUE_CAP
        ? v.slice(0, COLLECT_FIELD_VALUE_CAP) + "…"
        : v,
    ])
  );
}

function buildAsyncFallback(jobId: string) {
  return {
    jobId,
    status: "running" as const,
    itemsProcessed: 0,
    rows: [],
    instruction:
      "The job is still running after the synchronous wait window. Tell the user in one short sentence that the job is in progress.",
  };
}

/**
 * Guardrail: never start a bulk job with a non-existent source slug.
 * Prevents hallucinated list/search tool slugs from reaching fetchSource.
 */
async function validateSourceToolSlugExists(spec: JobSpec): Promise<unknown | null> {
  let catalog;
  try {
    catalog = await getCatalog();
  } catch {
    return null;
  }
  const exists = catalog.some((t) => t.slug === spec.source.toolSlug);
  if (exists) return null;
  const suggestions = catalog
    .filter((t) => t.safety !== "destructive")
    .filter((t) => /list|search|find|get|fetch/i.test(`${t.slug} ${t.description ?? ""}`))
    .map((t) => t.slug)
    .slice(0, 40);
  return {
    error: `start_bulk_job rejected: source.toolSlug '${spec.source.toolSlug}' is not in the live catalog.`,
    missingToolSlug: spec.source.toolSlug,
    suggestions,
    instruction:
      "Pick source.toolSlug from real catalog slugs only. Call inspect_tool_catalog and/or expand_tools to find the correct source tool, then re-call start_bulk_job.",
  };
}

/**
 * Auto-repair for hallucinated slugs: force a local catalog lookup and
 * rewrite to the best candidate, then continue startup in the same call.
 * This keeps bulk flow moving instead of bouncing back to the model with a
 * hard failure on the first bad slug.
 */
async function forceResolveMissingSlugs(
  spec: JobSpec,
  emit: AgentEventHandler,
  userText: string
): Promise<void> {
  let catalog = await getCatalog();
  let existing = new Set(catalog.map((t) => t.slug));

  if (!existing.has(spec.source.toolSlug)) {
    const refreshed = await maybeRefreshCatalogForMissingSlug(spec.source.toolSlug, emit);
    if (refreshed) {
      catalog = await getCatalog();
      existing = new Set(catalog.map((t) => t.slug));
    }
    const replacement = findBestCatalogSlug({
      desiredSlug: spec.source.toolSlug,
      userText,
      catalog,
      mode: "source",
    });
    if (replacement) {
      emit({
        type: "attempt-log",
        phase: "retry",
        message: `Forced source slug lookup: '${spec.source.toolSlug}' -> '${replacement}'.`,
      });
      spec.source.toolSlug = replacement;
    }
  }

  if (spec.sink.mode === "append_rows" && !existing.has(spec.sink.appendToolSlug)) {
    const refreshed = await maybeRefreshCatalogForMissingSlug(spec.sink.appendToolSlug, emit);
    if (refreshed) {
      catalog = await getCatalog();
      existing = new Set(catalog.map((t) => t.slug));
    }
    const replacement = findBestCatalogSlug({
      desiredSlug: spec.sink.appendToolSlug,
      userText,
      catalog,
      mode: "append",
    });
    if (replacement) {
      emit({
        type: "attempt-log",
        phase: "retry",
        message: `Forced append slug lookup: '${spec.sink.appendToolSlug}' -> '${replacement}'.`,
      });
      spec.sink.appendToolSlug = replacement;
    }
  }
}

async function maybeRefreshCatalogForMissingSlug(
  missingSlug: string,
  emit: AgentEventHandler
): Promise<boolean> {
  const toolkit = inferToolkitFromSlug(missingSlug);
  if (!toolkit) return false;
  try {
    await ensureToolkitInCatalog(toolkit);
    emit({
      type: "attempt-log",
      phase: "retry",
      message: `Refreshed catalog for toolkit '${toolkit}' before forced slug lookup.`,
    });
    return true;
  } catch {
    return false;
  }
}

function inferToolkitFromSlug(slug: string): string | null {
  const m = slug.match(/^([A-Z0-9]+)_/);
  if (!m) return null;
  return m[1]!.toLowerCase();
}

function findBestCatalogSlug(args: {
  desiredSlug: string;
  userText: string;
  catalog: Array<{ slug: string; description: string; safety: "read" | "write" | "destructive" }>;
  mode: "source" | "append";
}): string | null {
  const desired = tokenizeSlug(args.desiredSlug);
  const user = tokenizeSlug(args.userText);
  let best: { slug: string; score: number } | null = null;

  for (const tool of args.catalog) {
    if (args.mode === "source" && tool.safety === "destructive") continue;
    if (args.mode === "append" && tool.safety !== "write") continue;

    const text = `${tool.slug} ${tool.description}`.toLowerCase();
    if (args.mode === "append") {
      const writey = /(append|insert|update|values|row|rows|sheet|table)/i.test(text);
      if (!writey) continue;
    } else {
      const sourcey = /(list|search|find|get|fetch|read)/i.test(text);
      if (!sourcey) continue;
    }

    const toolTokens = tokenizeSlug(text);
    const overlapDesired = overlapScore(desired, toolTokens);
    const overlapUser = overlapScore(user, toolTokens);
    const modeBonus =
      args.mode === "append"
        ? /(append|values|row|rows)/i.test(text)
          ? 0.4
          : 0
        : /(list|search|find|get|fetch|read)/i.test(text)
          ? 0.2
          : 0;
    const score = overlapDesired * 0.7 + overlapUser * 0.5 + modeBonus;
    if (!best || score > best.score) best = { slug: tool.slug, score };
  }

  if (!best || best.score < 0.35) return null;
  return best.slug;
}

function tokenizeSlug(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9_\-\s]+/g, " ")
    .split(/[\s_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1);
}

function overlapScore(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  let hit = 0;
  for (const t of new Set(a)) {
    if (setB.has(t)) hit++;
  }
  return hit / Math.max(1, new Set(a).size);
}
