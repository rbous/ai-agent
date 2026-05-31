/**
 * Pagination adapter contract. A toolkit-specific paginator inspects the
 * tool slug + last args + last response, and either returns the next-page
 * args or null to signal "no more pages." Adding Slack tomorrow = add one
 * adapter file, register it in ./index.ts, done.
 */
export type PaginatorAdapter = {
  matches: (
    slug: string,
    prevArgs: Record<string, unknown>,
    result: unknown
  ) => boolean;
  nextArgs: (
    prevArgs: Record<string, unknown>,
    result: unknown,
    pageNum: number
  ) => Record<string, unknown> | null;
};
