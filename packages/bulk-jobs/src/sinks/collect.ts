import type { Row } from "../types";
import type { Sink } from "./types";

/**
 * In-memory sink. Buffers up to `limit` rows; further rows are counted
 * (so the summary reflects the true total) but not retained. Used for the
 * "show me X" prompt family where the agent will turn around and summarize
 * the rows in chat — keeping more than a couple hundred is pointless.
 */
export function collectSink(limit: number): Sink {
  const buffer: Row[] = [];
  let total = 0;

  return {
    open: async () => ({}),
    appendRows: async (rows) => {
      total += rows.length;
      for (const row of rows) {
        if (buffer.length >= limit) break;
        buffer.push(row);
      }
    },
    close: async () => {
      const suffix = total > buffer.length ? `; showing first ${buffer.length}` : "";
      return {
        rows: buffer,
        summary: `${total} collected row${total === 1 ? "" : "s"}${suffix}`,
      };
    },
  };
}
