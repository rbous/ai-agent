import { getCatalog } from "./catalog";
import { classifySafety } from "./safety";
import type { Safety } from "./types";

const cache = new Map<string, Safety>();

/**
 * SafetyLookup implementation backed by the indexed catalog. Falls back to
 * slug-only classification if the slug isn't in the catalog (covers tools
 * the agent discovers via expand_tools before a reindex).
 *
 * Shaped to satisfy @mini-rube/executor's SafetyLookup type — but the
 * tool-router package doesn't import executor, so the dependency stays
 * one-directional.
 */
export async function catalogSafetyLookup(slug: string): Promise<Safety> {
  const cached = cache.get(slug);
  if (cached) return cached;

  const catalog = await getCatalog();
  const found = catalog.find((t) => t.slug === slug);
  const s: Safety = found?.safety ?? classifySafety(slug);
  cache.set(slug, s);
  return s;
}
