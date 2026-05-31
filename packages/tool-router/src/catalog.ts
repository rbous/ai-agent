import { existsSync, mkdirSync, unlinkSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getRawTools, getRegisteredToolkits, syncAuthConfigsFromComposio } from "@mini-rube/composio";
import { embedBatch } from "./embeddings";
import { classifySafety } from "./safety";
import type { CatalogTool, IndexedTool } from "./types";

export type CatalogConfig = {
  /** When omitted, falls back to the composio package's registered toolkits. */
  toolkits?: string[];
  cachePath: string;
};

export const DEFAULT_CONFIG: CatalogConfig = {
  cachePath: join(process.cwd(), "data", "tool-index.json"),
};

/**
 * Compose the embedding text. Slug tokens lead so position weight in the
 * embedding model surfaces discriminating qualifiers; description and a
 * pruned input-field list follow.
 */
export function buildSearchText(tool: {
  slug: string;
  toolkit: string;
  description: string;
  inputParameters: unknown;
}): string {
  const params =
    (tool.inputParameters as {
      properties?: Record<string, unknown>;
      required?: string[];
    } | null) ?? {};
  const properties = params.properties ?? {};
  const required: string[] = params.required ?? [];
  const allKeys = Object.keys(properties);
  const requiredNames = required.filter((k) => allKeys.includes(k));
  const otherNames = allKeys.filter((k) => !required.includes(k)).slice(0, 8);
  const raw = `${tool.slug} ${tool.toolkit} ${tool.description} Inputs: ${requiredNames.join(" ")} | ${otherNames.join(" ")}`;
  return raw.slice(0, 600);
}

function normalizeRaw(raw: unknown): CatalogTool {
  const t = raw as {
    slug?: string;
    name?: string;
    toolkit?: { slug?: string };
    description?: string;
    inputParameters?: unknown;
  };
  const slug = t.slug ?? t.name ?? "UNKNOWN";
  const toolkit = t.toolkit?.slug ?? "unknown";
  const description = t.description ?? "";
  const inputParameters = t.inputParameters ?? null;
  return {
    slug,
    toolkit,
    description,
    inputParameters,
    searchText: buildSearchText({ slug, toolkit, description, inputParameters }),
    safety: classifySafety(slug),
  };
}

async function resolveToolkits(config: CatalogConfig): Promise<string[]> {
  if (config.toolkits && config.toolkits.length > 0) return config.toolkits;
  await syncAuthConfigsFromComposio();
  const registered = getRegisteredToolkits();
  if (registered.length === 0) {
    throw new Error(
      "[catalog] no Composio auth configs found. Connect a toolkit or create an auth config in Composio."
    );
  }
  return registered;
}

async function build(config: CatalogConfig): Promise<IndexedTool[]> {
  const t0 = Date.now();
  const toolkits = await resolveToolkits(config);
  const raw: unknown[] = [];

  for (const toolkit of toolkits) {
    try {
      const tools = await getRawTools([toolkit]);
      if (!tools || tools.length === 0) {
        console.warn(`[catalog] no tools for "${toolkit}" — skipping`);
      } else {
        raw.push(...tools);
      }
    } catch (err) {
      console.warn(`[catalog] failed to fetch "${toolkit}":`, (err as Error).message);
    }
  }

  const catalog = raw.map(normalizeRaw);

  // Guard against persisting an empty cache: if every toolkit fetch failed
  // (e.g. Composio API down at first boot) we'd otherwise write `[]` to
  // disk and every subsequent boot would silently load 0 tools. Bail out
  // and let the caller retry instead.
  if (catalog.length === 0) {
    throw new Error(
      `[catalog] no tools fetched from any of: ${toolkits.join(", ")}. Refusing to write empty cache.`
    );
  }

  const CHUNK = 32;
  const embeddings: number[][] = [];
  for (let i = 0; i < catalog.length; i += CHUNK) {
    const chunk = catalog.slice(i, i + CHUNK).map((t) => t.searchText);
    embeddings.push(...(await embedBatch(chunk)));
  }

  const indexed: IndexedTool[] = catalog.map((t, i) => {
    const embedding = embeddings[i];
    if (!embedding) throw new Error(`missing embedding for ${t.slug}`);
    return { ...t, embedding };
  });

  mkdirSync(dirname(config.cachePath), { recursive: true });
  writeFileSync(config.cachePath, JSON.stringify(indexed), "utf-8");
  console.log(`[catalog] built ${indexed.length} tools in ${Date.now() - t0}ms`);
  return indexed;
}

async function indexRawTools(raw: unknown[]): Promise<IndexedTool[]> {
  const catalog = raw.map(normalizeRaw);
  const CHUNK = 32;
  const embeddings: number[][] = [];
  for (let i = 0; i < catalog.length; i += CHUNK) {
    const chunk = catalog.slice(i, i + CHUNK).map((t) => t.searchText);
    embeddings.push(...(await embedBatch(chunk)));
  }
  return catalog.map((t, i) => {
    const embedding = embeddings[i];
    if (!embedding) throw new Error(`missing embedding for ${t.slug}`);
    return { ...t, embedding };
  });
}

async function loadOrBuild(config: CatalogConfig): Promise<IndexedTool[]> {
  if (existsSync(config.cachePath)) {
    const parsed = JSON.parse(readFileSync(config.cachePath, "utf-8")) as IndexedTool[];
    console.log(`[catalog] loaded ${parsed.length} cached tools`);
    return parsed;
  }
  return build(config);
}

let memoized: Promise<IndexedTool[]> | null = null;
let memoConfig: CatalogConfig = DEFAULT_CONFIG;

export function configureCatalog(config: Partial<CatalogConfig>) {
  memoConfig = { ...DEFAULT_CONFIG, ...config };
  memoized = null;
}

/**
 * Wrap loadOrBuild so a build failure clears the cached promise — otherwise
 * the rejected promise would be handed out forever and the system couldn't
 * recover from a transient Composio outage at first boot.
 */
async function buildAndCache(config: CatalogConfig): Promise<IndexedTool[]> {
  try {
    return await loadOrBuild(config);
  } catch (err) {
    memoized = null;
    throw err;
  }
}

export function getCatalog(): Promise<IndexedTool[]> {
  if (!memoized) memoized = buildAndCache(memoConfig);
  return memoized;
}

export async function rebuildCatalog(): Promise<IndexedTool[]> {
  if (existsSync(memoConfig.cachePath)) unlinkSync(memoConfig.cachePath);
  memoized = buildAndCache(memoConfig);
  return memoized;
}

export async function ensureToolkitInCatalog(toolkit: string): Promise<IndexedTool[]> {
  const normalized = toolkit.trim().toLowerCase();
  if (!normalized) throw new Error("Toolkit slug is required.");

  const current = await getCatalog();
  if (current.some((t) => t.toolkit === normalized)) return current;

  const raw = await getRawTools([normalized]);
  if (!raw || raw.length === 0) {
    throw new Error(`[catalog] no tools fetched for "${normalized}".`);
  }

  const indexed = await indexRawTools(raw);
  const bySlug = new Map<string, IndexedTool>();
  for (const tool of [...current, ...indexed]) bySlug.set(tool.slug, tool);
  const next = [...bySlug.values()];

  mkdirSync(dirname(memoConfig.cachePath), { recursive: true });
  writeFileSync(memoConfig.cachePath, JSON.stringify(next), "utf-8");
  memoized = Promise.resolve(next);
  console.log(`[catalog] added ${indexed.length} tools for "${normalized}"`);
  return next;
}
