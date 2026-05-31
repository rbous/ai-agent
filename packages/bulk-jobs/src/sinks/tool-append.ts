import { executeTool, type SafetyLookup } from "@mini-rube/executor";
import type { Artifact, Row } from "../types";
import type { Sink } from "./types";
import { sanitizeCell } from "./sanitize";

export type ToolAppendSinkConfig = {
  /** Composio tool that writes a batch of rows (e.g. a sheet append, a Notion DB insert). */
  appendToolSlug: string;
  /** Every arg the tool needs to identify the destination, minus the rows array. */
  appendArgsBase: Record<string, unknown>;
  /** The arg key the row matrix is merged in under (e.g. "values" for Sheets). */
  appendValuesField: string;
  /** Column headers — these double as the row keys the extractor must emit. */
  headers: string[];
  /** Optional artifact hint for the UI. */
  destinationUrl?: string;
  destinationTitle?: string;
  jobId: string;
  sourceSlug: string;
  userId: string;
  signal: AbortSignal;
  safetyLookup?: SafetyLookup;
};

/**
 * Generic row sink: writes via a caller-nominated tool, zero hardcoded
 * toolkit slugs. The model wires the destination (creates the sheet /
 * Notion db / whatever) BEFORE calling start_bulk_job and passes the
 * append tool + arg shape here. Replaces the old googleSheetsSink — see
 * v1's `appendRowsBatch` for the same shape.
 *
 * open() emits the artifact and writes a __META__ row + headers row.
 * appendRows() ships each batch as a 2-D row matrix.
 */
export function toolAppendSink(config: ToolAppendSinkConfig): Sink {
  const append = async (matrix: unknown[][]) => {
    const r = await executeTool(
      {
        toolSlug: config.appendToolSlug,
        userId: config.userId,
        args: { ...config.appendArgsBase, [config.appendValuesField]: matrix },
        options: { signal: config.signal },
      },
      config.safetyLookup
    );
    // "API accepted my call but wrote nothing" — catch this as a real error,
    // not a silent success. Sheets-style append responses surface either a
    // top-level/nested `updates.updatedRows`/`updatedCells` field (typical
    // for Google Sheets), or a similarly-named "rowsAffected"/"insertedCount"
    // on other row-append APIs. If we sent N rows and the response indicates
    // zero, the upstream silently no-op'd (locale-mismatched range, missing
    // permission scope, etc.). Generic shape detection — no toolkit slugs.
    if (r.ok && matrix.length > 0 && responseWroteNothing(r.data)) {
      return {
        ok: false,
        toolSlug: config.appendToolSlug,
        error: {
          code: "UPSTREAM_ERROR" as const,
          message: `${config.appendToolSlug} returned successful=true but reported 0 rows written for a ${matrix.length}-row batch — destination args are likely wrong (e.g. sheet/tab name mismatch). args=${JSON.stringify(config.appendArgsBase)}`,
          recoverable: false,
        },
        metadata: { durationMs: r.metadata.durationMs, retries: r.metadata.retries },
      } as const;
    }
    return r;
  };

  return {
    open: async () => {
      const metaRow = [
        "__META__",
        "mini-rube bulk job",
        config.jobId,
        new Date().toISOString(),
        config.sourceSlug,
        config.destinationTitle ?? "",
      ];
      const r = await append([metaRow, config.headers]);
      if (!r.ok) {
        throw new Error(`failed to write headers via ${config.appendToolSlug}: ${r.error.message}`);
      }

      const artifact: Artifact | undefined =
        config.destinationUrl || config.destinationTitle
          ? {
              type: "sheet",
              name: config.destinationTitle ?? config.appendToolSlug,
              url: config.destinationUrl,
              metadata: { jobId: config.jobId, appendToolSlug: config.appendToolSlug },
            }
          : undefined;
      return artifact ? { artifact } : {};
    },

    appendRows: async (rows: Row[]) => {
      if (rows.length === 0) return;
      const matrix = rows.map((row) => {
        // Exact header-key match first; fall back to a normalized match so a
        // row keyed "lastJob" still fills the "Last Job" column.
        const byNorm = new Map(Object.entries(row).map(([k, v]) => [normalizeKey(k), v]));
        return config.headers.map((h) =>
          sanitizeCell(h in row ? row[h] : byNorm.get(normalizeKey(h)))
        );
      });
      const r = await append(matrix);
      if (!r.ok) throw new Error(`${config.appendToolSlug}: ${r.error.message}`);
    },

    close: async () => ({}),
  };
}

/** Casing/spacing/punctuation-insensitive key for matching row keys to columns. */
function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Walks a tool response shallowly looking for any of the well-known
 * row-count fields (updatedRows, updatedCells, rowsAffected, insertedCount,
 * insertedRows). Returns true only if at least one such field is present
 * AND every present field reports zero. If none are present we can't tell;
 * assume success and let the runner proceed.
 */
function responseWroteNothing(data: unknown): boolean {
  const COUNT_KEYS = new Set([
    "updatedRows",
    "updatedCells",
    "rowsAffected",
    "insertedCount",
    "insertedRows",
    "appendedRows",
  ]);
  const found: number[] = [];

  const visit = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object" || depth > 4) return;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (COUNT_KEYS.has(k) && typeof val === "number") {
        found.push(val);
      } else if (val && typeof val === "object") {
        visit(val, depth + 1);
      }
    }
  };
  visit(data, 0);
  return found.length > 0 && found.every((n) => n === 0);
}
