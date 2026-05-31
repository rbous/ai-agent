import type { PaginatorAdapter } from "./types";
import { getInnerArray } from "./shape";

/**
 * GitHub list-style: full array per page, no explicit cursor.
 * Stop when the page comes back shorter than per_page (last page).
 */
export const githubArrayPaginator: PaginatorAdapter = {
  matches: (slug, _args, result) =>
    /^GITHUB_LIST_/.test(slug) && Array.isArray(getInnerArray(result)),
  nextArgs: (prevArgs, result, pageNum) => {
    const arr = getInnerArray(result);
    if (!Array.isArray(arr)) return null;
    const perPage = (prevArgs.per_page as number | undefined) ?? 30;
    if (arr.length === 0 || arr.length < perPage) return null;
    return { ...prevArgs, page: pageNum + 1 };
  },
};

/**
 * GitHub search-style: response wraps results in { total_count, items: [] }.
 * Stop when all items are fetched (total_count reached) or a page is short.
 */
export const githubSearchPaginator: PaginatorAdapter = {
  matches: (slug, _args, result) => {
    if (!/^GITHUB_SEARCH_/.test(slug)) return false;
    const r = result as Record<string, unknown> | null;
    if (!r) return false;
    const top = (r.data ?? r) as Record<string, unknown>;
    return typeof top.total_count === "number" && Array.isArray(top.items);
  },
  nextArgs: (prevArgs, result, pageNum) => {
    const r = result as Record<string, unknown>;
    const top = ((r.data ?? r) as Record<string, unknown>);
    const items = top.items as unknown[];
    const totalCount = top.total_count as number;
    const perPage = (prevArgs.per_page as number | undefined) ?? 30;
    const fetched = (pageNum) * perPage;
    if (items.length === 0 || items.length < perPage || fetched >= totalCount) return null;
    return { ...prevArgs, page: pageNum + 1 };
  },
};
