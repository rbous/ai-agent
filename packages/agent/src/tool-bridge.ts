import { tool, jsonSchema } from "ai";
import { executeTool, type Safety, type SafetyLookup } from "@mini-rube/executor";
import type { RoutedTool } from "@mini-rube/tool-router";
import type { AgentEventHandler } from "./events";
import { compactToolInputSchema } from "./compact-schema";
import { truncatePreview } from "./message-utils";

const ARGS_PREVIEW_CAP = 800;
const RESULT_PREVIEW_CAP = 800;
const MODEL_RESULT_SOFT_CAP = 5_000;
const MODEL_RESULT_HARD_CAP = 10_000;
const TOOL_CALL_TIMEOUT_MS = 45_000;

let toolCallSeq = 1;
function nextToolCallId(): string {
  return `tc-${Date.now()}-${toolCallSeq++}`;
}

/**
 * Convert routed Composio tools into AI SDK tool definitions. Each tool's
 * execute() wraps the executor call and emits agent events at every
 * lifecycle moment (start, result/error). The model sees only the result
 * value (or error+hint object) — events are an orthogonal channel for
 * the UI.
 */
type AttachmentResolver = (
  attachmentId: string,
  toolSlug: string,
  toolkitSlug: string
) => Promise<{ name: string; mimetype: string; s3key: string }>;

export function buildRoutedTools(args: {
  routed: RoutedTool[];
  userId: string;
  emit: AgentEventHandler;
  safetyLookup?: SafetyLookup;
  enforceBulkFirst?: boolean;
  /** Turn-scoped set of executed call signatures, for duplicate suppression. */
  seenSignatures?: Set<string>;
  /** Called per tool execution to materialize `{__attachmentId}` placeholders. */
  resolveAttachment?: AttachmentResolver;
}) {
  // AI SDK `tool()` is overloaded by whether `execute` is set. Typing the
  // accumulator with a fixed overload picks the wrong arm; the downstream
  // consumer (`streamText`) accepts the loose record shape unchanged.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: Record<string, any> = {};

  for (const r of args.routed) {
    out[r.slug] = tool({
      description: r.description,
      parameters: jsonSchema(compactToolInputSchema(r.inputParameters)),
      execute: async (rawArgs: unknown) => {
        const callArgs = (rawArgs ?? {}) as Record<string, unknown>;
        const id = nextToolCallId();
        // Always log raw args at entry — tells us what shape the model emitted,
        // independent of any materialization we do downstream.
        console.log(`[tool-bridge] EXEC ${r.slug} rawArgs=${JSON.stringify(callArgs)}`);

        if (args.enforceBulkFirst) {
          const safety = await lookupSafety(args.safetyLookup, r.slug);
          if (safety === "read") {
            args.emit({ type: "tool-call-ignored", id, slug: r.slug, reason: "shadowed-by-bulk" });
            return {
              ignored: true,
              reason:
                "Collection-scale request: direct read/list call blocked. Call start_bulk_job first, then report progress/results.",
            };
          }
        }

        // Suppress an identical (slug + args) call already made this turn —
        // it's almost always the model looping. Surface it as an ignored chip
        // and hand the model a note instead of re-running the side effect.
        if (args.seenSignatures) {
          const signature = `${r.slug}:${stableStringify(callArgs)}`;
          if (args.seenSignatures.has(signature)) {
            args.emit({ type: "tool-call-ignored", id, slug: r.slug, reason: "duplicate" });
            return { ignored: true, reason: "Duplicate call suppressed; reuse the previous result." };
          }
          args.seenSignatures.add(signature);
        }

        args.emit({
          type: "tool-call-start",
          id,
          slug: r.slug,
          argsPreview: truncatePreview(callArgs, ARGS_PREVIEW_CAP),
        });

        let materializedArgs: Record<string, unknown>;
        try {
          materializedArgs = (await materializeAttachments(
            callArgs,
            args.resolveAttachment,
            r.slug,
            r.toolkit
          )) as Record<string, unknown>;
          // Diagnostic: log when args changed (i.e. a placeholder was resolved).
          // Helps confirm whether materialization actually runs.
          if (JSON.stringify(materializedArgs) !== JSON.stringify(callArgs)) {
            console.log(`[tool-bridge] ${r.slug} args materialized.`);
            console.log(`[tool-bridge]   before: ${JSON.stringify(callArgs)}`);
            console.log(`[tool-bridge]   after:  ${JSON.stringify(materializedArgs)}`);
          } else if (args.resolveAttachment && containsAttachmentPlaceholder(callArgs)) {
            // Placeholder was present but materializeAttachments didn't change anything.
            // That means the placeholder shape isn't what the materializer expects.
            console.warn(
              `[tool-bridge] ${r.slug} args contain an attachment placeholder but materializer did not transform it. ` +
                `Args: ${JSON.stringify(callArgs)}`
            );
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          args.emit({
            type: "tool-call-error",
            id,
            ok: false,
            durationMs: 0,
            error: { code: "attachment_resolve_failed", message },
          });
          return {
            error: message,
            hint: "Attachment upload to Composio failed for this tool. The attachment id may be invalid, or the file is no longer available. Ask the user to re-attach.",
          };
        }

        // Reads opt into the executor's adaptive page-size shrink: on a 413 the
        // page is retried at a smaller size rather than failing the turn. maxPages:1
        // keeps this a single logical fetch — we want the shrink, NOT a multi-page
        // merge, which would only grow the payload and trip the downstream context
        // clamp. Writes stay unpaginated (shrinking a write's page size is meaningless).
        const safety = await lookupSafety(args.safetyLookup, r.slug);
        const result = await executeTool(
          {
            toolSlug: r.slug,
            userId: args.userId,
            args: materializedArgs,
            options: {
              signal: AbortSignal.timeout(TOOL_CALL_TIMEOUT_MS),
              paginate: safety === "read",
              maxPages: 1,
              inputSchema: r.inputParameters,
            },
          },
          args.safetyLookup
        );

        if (result.ok) {
          const modelData = clampModelToolResult(result.data, MODEL_RESULT_SOFT_CAP, MODEL_RESULT_HARD_CAP);
          args.emit({
            type: "tool-call-result",
            id,
            ok: true,
            durationMs: result.metadata.durationMs,
            resultPreview: truncatePreview(result.data, RESULT_PREVIEW_CAP),
          });
          return modelData;
        }

        args.emit({
          type: "tool-call-error",
          id,
          ok: false,
          durationMs: result.metadata.durationMs,
          error: {
            code: result.error.code,
            message: result.error.message,
            hint: result.error.hint,
          },
        });
        // The model receives a hint object so it can plan a recovery.
        return { error: result.error.message, hint: result.error.hint };
      },
    });
  }

  return out;
}

async function lookupSafety(
  lookup: SafetyLookup | undefined,
  slug: string
): Promise<Safety> {
  if (!lookup) return "write";
  try {
    return await lookup(slug);
  } catch {
    return "write";
  }
}

/** Diagnostic helper: does the value tree contain an __attachmentId anywhere? */
function containsAttachmentPlaceholder(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsAttachmentPlaceholder);
  const obj = value as Record<string, unknown>;
  if (typeof obj.__attachmentId === "string") return true;
  return Object.values(obj).some(containsAttachmentPlaceholder);
}

/**
 * Walk tool args looking for `{ __attachmentId: "<id>" }` placeholders and
 * swap each one for the real Composio file reference. Recursive so the
 * placeholder can sit anywhere in the tree (top-level field, nested object,
 * array element). No-op if no resolver was provided.
 */
async function materializeAttachments(
  value: unknown,
  resolver: AttachmentResolver | undefined,
  toolSlug: string,
  toolkitSlug: string
): Promise<unknown> {
  if (!resolver) return value;
  if (value === null) return value;
  // String values: Composio tool schemas often type attachment fields as
  // string, which forces the model to JSON-encode the placeholder. Try to
  // parse and resolve.
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") && trimmed.includes("__attachmentId")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed && typeof parsed.__attachmentId === "string") {
          return await resolver(parsed.__attachmentId, toolSlug, toolkitSlug);
        }
      } catch {
        // Not valid JSON — fall through and return the original string.
      }
    }
    return value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      out.push(await materializeAttachments(item, resolver, toolSlug, toolkitSlug));
    }
    return out;
  }
  const obj = value as Record<string, unknown>;
  const aid = obj.__attachmentId;
  if (typeof aid === "string") {
    return resolver(aid, toolSlug, toolkitSlug);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = await materializeAttachments(v, resolver, toolSlug, toolkitSlug);
  }
  return out;
}

/** Order-independent JSON for signature comparison (sorts object keys). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}

/**
 * Keep tool payloads provider-safe before they are sent back into model
 * context as tool results. Some providers fail hard on oversized blocks.
 */
function clampModelToolResult(value: unknown, softCapChars: number, hardCapChars: number): unknown {
  try {
    const json = JSON.stringify(value);
    if (json.length <= softCapChars) return value;
    if (json.length <= hardCapChars) {
      return {
        _requires_continue: true,
        estimatedSize: json.length,
        suggestedStrategy: "ask-user-continue-or-narrow",
        message:
          "Tool result is large. Ask the user whether to continue with full output (higher token cost) or narrow scope. If the user declines, switch strategy: page/filter results or start_bulk_job for collection-scale processing.",
      };
    }
    return {
      _requires_continue: true,
      estimatedSize: json.length,
      suggestedStrategy: "narrow-or-bulk",
      message:
        "Tool result is too large for safe context injection. Ask the user to continue with paging/filtering. If they decline full output, use start_bulk_job for collection-scale work instead of loading everything into memory.",
    };
  } catch {
    const text = String(value);
    if (text.length <= softCapChars) return text;
    if (text.length <= hardCapChars) {
      return {
        _requires_continue: true,
        estimatedSize: text.length,
        suggestedStrategy: "ask-user-continue-or-narrow",
        message:
          "Tool result is large. Ask the user whether to continue with full output (higher token cost) or narrow scope. If the user declines, switch strategy: page/filter results or start_bulk_job for collection-scale processing.",
      };
    }
    return {
      _requires_continue: true,
      estimatedSize: text.length,
      suggestedStrategy: "narrow-or-bulk",
      message:
        "Tool result is too large for safe context injection. Ask the user to continue with paging/filtering. If they decline full output, use start_bulk_job for collection-scale work instead of loading everything into memory.",
    };
  }
}
