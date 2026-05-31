import type { Row } from "../types";
import type { Transform } from "./types";

/**
 * No transform — flatten the item to a row. Used when the caller doesn't
 * supply a `transformPrompt` (e.g. issues → sheet maps source fields
 * directly into columns).
 */
export const passthroughTransform: Transform = async (item) => {
  if (item && typeof item === "object") return item as Row;
  return { value: String(item) };
};
