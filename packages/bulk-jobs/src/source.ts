import { executeTool, getInnerArray, type SafetyLookup } from "@mini-rube/executor";
import { getCatalog } from "@mini-rube/tool-router";
import type { JobSpec } from "./types";

export type SourceResult =
  | { ok: true; items: unknown[]; pageCount: number }
  | { ok: false; errorMessage: string };

/**
 * Run the source step: paginated fetch via the executor, then array
 * extraction. Reuses the executor's getInnerArray rather than duplicating
 * the shape-poking logic. Returns the raw items; per-job + global caps
 * are applied by the runner, not here.
 */
export async function fetchSource(args: {
  spec: JobSpec;
  signal: AbortSignal;
  safetyLookup?: SafetyLookup;
  maxPages?: number;
  /** Stop paginating once this many items have been gathered. The runner
   *  passes the effective per-job cap so the upstream doesn't over-fetch
   *  (which wastes quota and risks 413s on the merged payload). */
  maxItems?: number;
}): Promise<SourceResult> {
  const { spec, signal, safetyLookup } = args;
  // getCatalog is memoized — one lookup per source fetch is cheap.
  const catalog = await getCatalog();
  const inputSchema = catalog.find((t) => t.slug === spec.source.toolSlug)?.inputParameters;

  const result = await executeTool(
    {
      toolSlug: spec.source.toolSlug,
      userId: spec.userId,
      args: spec.source.args,
      options: {
        paginate: spec.source.pagination !== "none",
        maxPages: args.maxPages ?? spec.source.maxPages ?? 50,
        maxItems: args.maxItems,
        signal,
        inputSchema,
      },
    },
    safetyLookup
  );
  if (!result.ok) {
    return {
      ok: false,
      errorMessage: `source error (${result.error.code}): ${result.error.message}`,
    };
  }
  const inner = getInnerArray(result.data);
  const items = Array.isArray(inner) ? inner : [];
  if (items.length === 0) {
    console.warn(
      `[bulk-jobs] source ${spec.source.toolSlug} returned 0 items.`,
      `pageCount=${result.metadata.pageCount ?? 1}`,
      `rawShape=${JSON.stringify(result.data)?.slice(0, 300)}`
    );
  }
  return { ok: true, items, pageCount: result.metadata.pageCount ?? 1 };
}
