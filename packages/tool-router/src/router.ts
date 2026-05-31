import { getCatalog } from "./catalog";
import { splitCapabilities } from "./capability-split";
import { searchByCapability, deprecationPenalty, slugSuffix, buildConnectedSuffixIndex, type Hit } from "./search";
import { expandPrerequisites } from "./prereq";
import { callJsonLLM } from "./llm";
import type { RoutedTool, RouteResult } from "./types";

const TOP_K_TOTAL = 10;
const TOP_K_PER_CAPABILITY = 5;
const TOP_K_ROUND2 = 8;
const READ_HINT_RE = /\b(read|list|show|view|fetch|get|find)\b/i;
const WRITE_HINT_RE = /\b(create|send|update|delete|remove|modify|write|add|archive|label|move)\b/i;
const MESSAGE_HINT_RE = /\b(email|emails|message|messages|inbox)\b/i;
const RERANK_CANDIDATES = 12;

/**
 * When the latest user message is too short to embed meaningfully ("yes",
 * "both", "do it"), fold recent context so the embedding has content.
 */
function effectiveMessage(message: string, recentContext?: string): string {
  const tokens = message.trim().split(/\s+/).filter(Boolean);
  if (tokens.length >= 4 || !recentContext) return message;
  return `${recentContext}\n${message}`;
}

function intentBias(message: string, hit: Hit): number {
  const wantsRead = READ_HINT_RE.test(message);
  const wantsWrite = WRITE_HINT_RE.test(message);
  const aboutMessages = MESSAGE_HINT_RE.test(message);
  if (!wantsRead || wantsWrite || !aboutMessages) return 0;
  if (hit.tool.safety === "destructive") return -0.5;
  if (hit.tool.safety === "write") return -0.2;
  return 0.25;
}

export async function routeTools(args: {
  message: string;
  connectedToolkits: string[];
  recentContext?: string;
}): Promise<RouteResult> {
  const message = effectiveMessage(args.message, args.recentContext);
  const { connectedToolkits } = args;

  // 1. Capability decomposition
  const capabilities = await splitCapabilities(message);

  // 2. Per-capability search (embedding mode, falling back to lexical on error)
  const catalog = await getCatalog();
  let searchMode: "embedding" | "lexical" = "embedding";
  const allHits: Hit[] = [];

  for (const cap of capabilities) {
    try {
      const hits = await searchByCapability(cap, catalog, TOP_K_PER_CAPABILITY, searchMode);
      allHits.push(
        ...hits.map((h) => ({
          ...h,
          score: h.score + deprecationPenalty(h.tool) + intentBias(message, h),
        }))
      );
    } catch (err) {
      if (searchMode === "embedding") {
        console.warn("[router] embedding failed, falling back to lexical:", (err as Error).message);
        searchMode = "lexical";
        const hits = await searchByCapability(cap, catalog, TOP_K_PER_CAPABILITY, "lexical");
        allHits.push(
          ...hits.map((h) => ({
            ...h,
            score: h.score + deprecationPenalty(h.tool) + intentBias(message, h),
          }))
        );
      }
    }
  }

  // 3. Dedupe by slug, keep highest score, cap at TOP_K_TOTAL
  const bySlug = new Map<string, Hit>();
  for (const hit of allHits) {
    const existing = bySlug.get(hit.tool.slug);
    if (!existing || hit.score > existing.score) bySlug.set(hit.tool.slug, hit);
  }
  let merged = [...bySlug.values()].sort((a, b) => b.score - a.score).slice(0, TOP_K_TOTAL);

  // 3b. Confidence-gated round 2 retrieval on weak first-pass confidence.
  if (needsSecondPass(merged)) {
    const round2 = await searchByCapability(message, catalog, TOP_K_ROUND2, "lexical");
    for (const hit of round2) {
      const existing = bySlug.get(hit.tool.slug);
      const candidate = {
        ...hit,
        score: hit.score + deprecationPenalty(hit.tool) + intentBias(message, hit),
      };
      if (!existing || candidate.score > existing.score) bySlug.set(hit.tool.slug, candidate);
    }
    merged = [...bySlug.values()].sort((a, b) => b.score - a.score).slice(0, TOP_K_TOTAL);
  }

  const reranked = await rerankHits(message, merged);

  // 4. Filter by connected toolkits, surface what's missing
  const missingByToolkit = new Map<string, { toolkit: string; topToolSlug: string; score: number }>();
  const connectedHits: Hit[] = [];

  for (const hit of reranked) {
    if (connectedToolkits.includes(hit.tool.toolkit)) {
      connectedHits.push(hit);
    } else if (!missingByToolkit.has(hit.tool.toolkit)) {
      missingByToolkit.set(hit.tool.toolkit, {
        toolkit: hit.tool.toolkit,
        topToolSlug: hit.tool.slug,
        score: hit.score,
      });
    }
  }

  const connectedRouted: RoutedTool[] = connectedHits.map((h) => ({
    slug: h.tool.slug,
    toolkit: h.tool.toolkit,
    description: h.tool.description,
    inputParameters: h.tool.inputParameters,
    score: h.score,
    source: h.source,
  }));

  // If search surfaced a tool from an unconnected toolkit, try a generic
  // equivalent in connected toolkits by matching slug suffixes
  // (e.g. FOO_VALUES_UPDATE <-> BAR_VALUES_UPDATE).
  const connectedBySuffix = buildConnectedSuffixIndex(catalog, connectedToolkits);

  for (const hit of reranked) {
    if (connectedToolkits.includes(hit.tool.toolkit)) continue;
    const equivalent = connectedBySuffix.get(slugSuffix(hit.tool.slug));
    if (!equivalent) continue;
    if (connectedRouted.some((t) => t.slug === equivalent.slug)) continue;
    connectedRouted.push({
      slug: equivalent.slug,
      toolkit: equivalent.toolkit,
      description: equivalent.description,
      inputParameters: equivalent.inputParameters,
      score: hit.score - 0.01,
      source: "expand",
    });
  }

  // If nothing connected matched, always surface at least one strongest
  // unconnected suggestion so the app can prompt for a connection.
  if (connectedRouted.length === 0 && missingByToolkit.size === 0) {
    const bestUnconnected = [...bySlug.values()]
      .filter((h) => !connectedToolkits.includes(h.tool.toolkit))
      .sort((a, b) => b.score - a.score)[0];
    if (bestUnconnected) {
      missingByToolkit.set(bestUnconnected.tool.toolkit, {
        toolkit: bestUnconnected.tool.toolkit,
        topToolSlug: bestUnconnected.tool.slug,
        score: bestUnconnected.score,
      });
    }
  }

  // 5. Prerequisite expansion (best-effort)
  let prereqAdded: RoutedTool[] = [];
  let prerequisiteCapabilities: Array<{ capability: string; matchedSlugs: string[] }> = [];
  try {
    const expansion = await expandPrerequisites({
      message,
      catalog,
      connected: connectedRouted,
      connectedToolkits,
      searchMode,
    });
    prereqAdded = expansion.added;
    prerequisiteCapabilities = expansion.capabilities;
  } catch {
    // best-effort
  }

  const selected = [...connectedRouted, ...prereqAdded].sort((a, b) => b.score - a.score);

  return {
    selected,
    missingConnections: [...missingByToolkit.values()],
    capabilities,
    prerequisiteCapabilities,
  };
}

function needsSecondPass(hits: Hit[]): boolean {
  if (hits.length === 0) return true;
  const best = hits[0]!.score;
  const second = hits[1]?.score ?? -Infinity;
  const spread = best - second;
  // Weak confidence when top score is low or ranking is too flat/ambiguous.
  return best < 0.7 || spread < 0.06;
}

/**
 * LLM semantic rerank over the top lexical/embedding candidates. This lets
 * the router prefer the tool that best matches user intent when several
 * similarly-scored slugs share keywords. Best-effort: if model output is
 * absent/invalid, the original rank is kept.
 */
async function rerankHits(message: string, hits: Hit[]): Promise<Hit[]> {
  if (hits.length <= 1) return hits;

  const capped = hits.slice(0, RERANK_CANDIDATES);
  const candidates = capped.map((h, i) => ({
    rank: i + 1,
    slug: h.tool.slug,
    toolkit: h.tool.toolkit,
    safety: h.tool.safety,
    description: h.tool.description.slice(0, 220),
    score: Number(h.score.toFixed(4)),
  }));

  const system = `You rerank candidate tools by semantic fit to the user request.
Return ONLY JSON: {"rankedSlugs": string[]}
Rules:
- Choose tools that directly perform the requested action, not adjacent maintenance operations.
- Prefer lower-risk tools when intent is ambiguous.
- Keep only slugs from the provided candidate list.`;

  const user = `User request:\n${message}\n\nCandidates:\n${JSON.stringify(candidates)}`;
  const out = await callJsonLLM(system, user, '{ "rankedSlugs": string[] }');
  const ranked = (out as { rankedSlugs?: unknown })?.rankedSlugs;
  if (!Array.isArray(ranked)) return hits;

  const allowed = new Set(capped.map((h) => h.tool.slug));
  const ordered = ranked.filter((s): s is string => typeof s === "string" && allowed.has(s));
  if (ordered.length === 0) return hits;

  const bySlug = new Map(hits.map((h) => [h.tool.slug, h]));
  const used = new Set<string>();
  const outHits: Hit[] = [];
  for (const slug of ordered) {
    const hit = bySlug.get(slug);
    if (!hit || used.has(slug)) continue;
    outHits.push(hit);
    used.add(slug);
  }
  for (const hit of hits) {
    if (!used.has(hit.tool.slug)) outHits.push(hit);
  }
  return outHits;
}
