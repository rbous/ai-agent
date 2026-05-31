import { searchTokens, tokensOverlap } from "./tokenize";
import type { IndexedTool } from "./types";

const K1 = 1.2;
const B = 0.75;

export type Bm25Index = {
  docs: Map<string, { counts: Map<string, number>; length: number }>;
  documentFrequency: Map<string, number>;
  averageLength: number;
  totalDocuments: number;
};

const cache = new WeakMap<IndexedTool[], Bm25Index>();

export function buildBm25Index(catalog: IndexedTool[]): Bm25Index {
  const hit = cache.get(catalog);
  if (hit) return hit;

  const docs = new Map<string, { counts: Map<string, number>; length: number }>();
  const documentFrequency = new Map<string, number>();
  let totalLength = 0;

  for (const tool of catalog) {
    // Index the same semantic text we embed (slug + toolkit + description + inputs),
    // not just slug, so lexical relevance can recover on noisy tool namespaces.
    const tokens = searchTokens(tool.searchText);
    const counts = new Map<string, number>();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    docs.set(tool.slug, { counts, length: tokens.length });
    totalLength += tokens.length;
    for (const t of new Set(tokens)) {
      documentFrequency.set(t, (documentFrequency.get(t) ?? 0) + 1);
    }
  }

  const index: Bm25Index = {
    docs,
    documentFrequency,
    averageLength: catalog.length === 0 ? 0 : totalLength / catalog.length,
    totalDocuments: catalog.length,
  };
  cache.set(catalog, index);
  return index;
}

/**
 * BM25 with token-overlap (`repo` ~ `repository`) — picks the highest-scoring
 * matching doc token per query token. IDF is what makes this win over Jaccard:
 * rare slug qualifiers (`authenticated`, `draft`) dominate scoring, which is
 * exactly the signal we need to disambiguate near-duplicate slugs.
 */
export function bm25Score(
  queryTokens: string[],
  tool: IndexedTool,
  index: Bm25Index
): number {
  const doc = index.docs.get(tool.slug);
  if (!doc || doc.length === 0 || index.averageLength === 0) return 0;

  let score = 0;
  for (const q of new Set(queryTokens)) {
    let best = 0;
    for (const [docTok, count] of doc.counts) {
      if (!tokensOverlap(q, docTok)) continue;
      const df = index.documentFrequency.get(docTok) ?? 0;
      const idf = Math.log(1 + (index.totalDocuments - df + 0.5) / (df + 0.5));
      const denom = count + K1 * (1 - B + B * (doc.length / index.averageLength));
      const s = idf * ((count * (K1 + 1)) / denom);
      if (s > best) best = s;
    }
    score += best;
  }
  return score;
}
