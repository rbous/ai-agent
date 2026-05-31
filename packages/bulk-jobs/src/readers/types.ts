export type ReadOk = { ok: true; content: unknown };
export type ReadErr = { ok: false; error: string };
export type ReadResult = ReadOk | ReadErr;

/**
 * Per-item read step. Takes one item from the source, returns enriched
 * content for the transform stage. Errors surface as ReadErr so the runner
 * can count them without bringing down the worker pool.
 */
export type Reader = (
  item: unknown,
  ctx: { userId: string; signal: AbortSignal }
) => Promise<ReadResult>;
