/**
 * Helpers for poking around Composio response shapes. Different toolkits
 * wrap their payload differently — sometimes the array is at the top level,
 * sometimes under `data`, sometimes under a named key like `items` or
 * `issues`. These helpers centralize the digging so paginator adapters
 * stay one-liners.
 */

const ARRAY_KEYS = ["items", "messages", "threads", "files", "events", "issues", "results"];

export function getField(obj: unknown, keys: string[]): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  const o = obj as Record<string, unknown>;
  for (const k of keys) if (k in o) return o[k];

  const data = o.data ?? o.response;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    for (const k of keys) if (k in d) return d[k];
  }
  return undefined;
}

/**
 * Locate the array inside a response payload, regardless of how the
 * upstream wraps it.
 */
export function getInnerArray(result: unknown): unknown {
  if (Array.isArray(result)) return result;
  if (!result || typeof result !== "object") return null;

  const r = result as Record<string, unknown>;
  if (Array.isArray(r.data)) return r.data;

  if (r.data && typeof r.data === "object") {
    const d = r.data as Record<string, unknown>;
    for (const k of ARRAY_KEYS) if (Array.isArray(d[k])) return d[k];
  }
  for (const k of ARRAY_KEYS) if (Array.isArray(r[k])) return r[k];
  return null;
}

/**
 * Concatenate arrays across pages while preserving the wrapper shape of the
 * first page. Strips pagination tokens from the merged result so downstream
 * consumers don't see stale next-page hints.
 */
export function mergePages(pages: unknown[]): unknown {
  if (pages.length === 0) return null;
  if (pages.length === 1) return pages[0];

  const first = pages[0];
  if (Array.isArray(first)) {
    return pages.flatMap((p) => (Array.isArray(p) ? p : []));
  }
  if (!first || typeof first !== "object") return first;

  const obj = first as Record<string, unknown>;

  for (const k of ARRAY_KEYS) {
    if (Array.isArray(obj[k])) {
      const merged = pages.flatMap((p) => {
        const arr = (p as Record<string, unknown>)?.[k];
        return Array.isArray(arr) ? arr : [];
      });
      const out: Record<string, unknown> = { ...obj, [k]: merged };
      delete out.nextPageToken;
      delete out.next_page_token;
      return out;
    }
  }

  if (obj.data && typeof obj.data === "object") {
    const data = obj.data as Record<string, unknown>;
    for (const k of ARRAY_KEYS) {
      if (Array.isArray(data[k])) {
        const merged = pages.flatMap((p) => {
          const d = (p as Record<string, unknown>)?.data as Record<string, unknown> | undefined;
          return Array.isArray(d?.[k]) ? (d![k] as unknown[]) : [];
        });
        const newData: Record<string, unknown> = { ...data, [k]: merged };
        delete newData.nextPageToken;
        delete newData.next_page_token;
        return { ...obj, data: newData };
      }
    }
  }
  return first;
}
