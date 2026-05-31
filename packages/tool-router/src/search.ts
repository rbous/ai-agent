import { embed, cosine } from "./embeddings";
import { buildBm25Index, bm25Score } from "./bm25";
import { argumentFitScore } from "./argument-fit";
import { searchTokens } from "./tokenize";
import type { IndexedTool, RouteSource } from "./types";

// Global blend weights. Same constants for every toolkit, every tool.
export const BM25_WEIGHT = 0.5;
export const ARGUMENT_FIT_WEIGHT = 0.45;

export type Hit = {
  tool: IndexedTool;
  score: number;
  source: Extract<RouteSource, "embedding" | "lexical">;
};

/** Tool slug minus its toolkit prefix, e.g. GMAIL_SEARCH_PEOPLE -> SEARCH_PEOPLE. */
export function slugSuffix(slug: string): string {
  const i = slug.indexOf("_");
  return i >= 0 ? slug.slice(i + 1) : slug;
}

/**
 * Index of connected-toolkit tools keyed by slug suffix. Lets a tool surfaced
 * from an unconnected toolkit be mapped to its connected equivalent
 * (GMAIL_SEARCH_PEOPLE -> GOOGLESUPER_SEARCH_PEOPLE when only googlesuper is
 * connected). Toolkit-agnostic: keyed purely on the shared suffix. First
 * connected toolkit wins on collision, matching catalog order.
 */
export function buildConnectedSuffixIndex(
  catalog: IndexedTool[],
  connectedToolkits: string[]
): Map<string, IndexedTool> {
  const bySuffix = new Map<string, IndexedTool>();
  for (const t of catalog) {
    if (!connectedToolkits.includes(t.toolkit)) continue;
    const key = slugSuffix(t.slug);
    if (bySuffix.has(key)) continue;
    bySuffix.set(key, t);
  }
  return bySuffix;
}

/**
 * Generic, toolkit-agnostic demotion for tools Composio marks as deprecated.
 * They're never the right choice and would otherwise outscore the live tool
 * on cosine similarity for some queries.
 */
export function deprecationPenalty(tool: IndexedTool): number {
  const text = `${tool.searchText} ${tool.description}`.toLowerCase();
  return text.includes("deprecated") ? -0.35 : 0;
}

export async function searchByCapability(
  capability: string,
  catalog: IndexedTool[],
  topK: number,
  mode: "embedding" | "lexical"
): Promise<Hit[]> {
  const queryTokens = searchTokens(capability);
  const bm25Index = buildBm25Index(catalog);
  const rawBm25 = catalog.map((t) => bm25Score(queryTokens, t, bm25Index));
  const maxBm25 = Math.max(...rawBm25, 0);
  const normalizedBm25 = (i: number) => (maxBm25 > 0 ? (rawBm25[i] ?? 0) / maxBm25 : 0);
  const argFit = (t: IndexedTool) => argumentFitScore(queryTokens, t.inputParameters);

  if (mode === "embedding") {
    const vec = await embed(capability);
    const scored = catalog.map((tool, i) => ({
      tool,
      score:
        cosine(vec, tool.embedding) +
        BM25_WEIGHT * normalizedBm25(i) +
        ARGUMENT_FIT_WEIGHT * argFit(tool),
      source: "embedding" as const,
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  const scored = catalog.map((tool, i) => ({
    tool,
    score:
      normalizedBm25(i) +
      ARGUMENT_FIT_WEIGHT * argFit(tool),
    source: "lexical" as const,
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
