import type { Sink } from "./types";

/**
 * Wraps a sink so write methods log instead of executing. open() returns
 * an empty result (no artifact created); appendRows() prints the count;
 * close() delegates to the inner sink so collect-style sinks still return
 * their buffered rows.
 *
 * Used by the runner when BULK_DRY_RUN is on. One decision, one place —
 * the runner doesn't need to thread dry-run booleans into every write.
 */
export function dryRunSink(inner: Sink, label: string): Sink {
  return {
    open: async () => {
      console.log(`[bulk-jobs:dry-run] ${label} sink open (no-op)`);
      return {};
    },
    appendRows: async (rows) => {
      console.log(`[bulk-jobs:dry-run] ${label} would append ${rows.length} rows`);
    },
    close: async () => inner.close(),
  };
}
