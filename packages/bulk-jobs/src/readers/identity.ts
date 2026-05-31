import type { Reader } from "./types";

/** No read step — pass the source item through unchanged. */
export const identityReader: Reader = async (item) => ({ ok: true, content: item });
