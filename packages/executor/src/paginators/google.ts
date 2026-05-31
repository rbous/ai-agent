import type { PaginatorAdapter } from "./types";
import { getField } from "./shape";

/**
 * Google-style: response carries a `nextPageToken` (camel) or
 * `next_page_token` (snake); pass it back as the matching arg key.
 */
export const googleTokenPaginator: PaginatorAdapter = {
  matches: (_slug, _args, result) =>
    getField(result, ["nextPageToken", "next_page_token"]) != null,
  nextArgs: (prevArgs, result) => {
    const token = getField(result, ["nextPageToken", "next_page_token"]);
    if (!token) return null;
    const usesCamel = "pageToken" in prevArgs || !("page_token" in prevArgs);
    return { ...prevArgs, [usesCamel ? "pageToken" : "page_token"]: token };
  },
};
