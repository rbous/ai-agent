import type { PaginatorAdapter } from "./types";
import { githubArrayPaginator, githubSearchPaginator } from "./github";
import { googleTokenPaginator } from "./google";

/**
 * Adapter registry. Order matters only when two adapters could match the
 * same response — the first one wins. Keep toolkit-specific adapters above
 * generic shape-based ones for that reason.
 */
export const PAGINATORS: PaginatorAdapter[] = [githubSearchPaginator, githubArrayPaginator, googleTokenPaginator];

export type { PaginatorAdapter } from "./types";
export { getInnerArray, mergePages } from "./shape";
