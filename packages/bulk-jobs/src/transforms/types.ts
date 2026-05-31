import type { Row } from "../types";

/**
 * Per-item transform. Takes the (possibly enriched) item, returns the row
 * the sink will write — or null when the item should be counted as failed.
 */
export type Transform = (item: unknown) => Promise<Row | null>;
