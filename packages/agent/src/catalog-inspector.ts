import { tool, jsonSchema } from "ai";
import { getCatalog } from "@mini-rube/tool-router";
import type { AgentEventHandler } from "./events";
import { truncatePreview } from "./message-utils";

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 40;
const RESULT_PREVIEW_CAP = 800;

export function buildInspectToolCatalogTool(args: {
  connectedToolkits: string[];
  emit: AgentEventHandler;
}) {
  return tool({
    description:
      "Inspect the live Composio tool catalog. Use this when the user asks what tools, integrations, capabilities, or tool counts are available. This reads the catalog dynamically; do not answer inventory questions from only the current routed tool list.",
    parameters: jsonSchema({
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Optional capability or keyword filter, such as 'issues', 'email', 'calendar', or 'create files'.",
        },
        toolkit: {
          type: "string",
          description:
            "Optional toolkit slug to filter by. Omit this to inspect all configured toolkits.",
        },
        limit: {
          type: "number",
          description: `Maximum number of matching example tools to return. Defaults to ${DEFAULT_LIMIT}; maximum ${MAX_LIMIT}.`,
        },
      },
    }),
    execute: async (rawInput: unknown) => {
      const id = `catalog-${Date.now()}`;
      const input = parseInput(rawInput);
      args.emit({
        type: "tool-call-start",
        id,
        slug: "inspect_tool_catalog",
        argsPreview: truncatePreview(input, 400),
      });
      const started = Date.now();
      const catalog = await getCatalog();
      const connected = new Set(args.connectedToolkits);

      const configuredToolkits = [...new Set(catalog.map((t) => t.toolkit))].sort();
      const byToolkit = configuredToolkits.map((toolkit) => ({
        toolkit,
        count: catalog.filter((t) => t.toolkit === toolkit).length,
        connected: connected.has(toolkit),
      }));

      const queryTokens = tokenize(input.query);
      const requestedToolkit = input.toolkit?.toLowerCase();
      const matches = catalog
        .filter((t) => !requestedToolkit || t.toolkit.toLowerCase() === requestedToolkit)
        .map((t) => ({ tool: t, score: scoreTool(t, queryTokens) }))
        .filter((hit) => queryTokens.length === 0 || hit.score > 0)
        .sort((a, b) => b.score - a.score || a.tool.slug.localeCompare(b.tool.slug))
        .slice(0, input.limit)
        .map((hit) => ({
          slug: hit.tool.slug,
          toolkit: hit.tool.toolkit,
          connected: connected.has(hit.tool.toolkit),
          safety: hit.tool.safety,
          description: hit.tool.description.slice(0, 220),
        }));

      const result = {
        totalTools: catalog.length,
        configuredToolkits: byToolkit,
        connectedToolkits: args.connectedToolkits,
        query: input.query || null,
        toolkit: input.toolkit || null,
        examples: matches,
        note:
          "Examples are selected from the live catalog. Tools from disconnected toolkits require connection before execution. For document tasks, DOWNLOAD_* tools are typically read/content steps.",
      };
      args.emit({
        type: "tool-call-result",
        id,
        ok: true,
        durationMs: Date.now() - started,
        resultPreview: truncatePreview(result, RESULT_PREVIEW_CAP),
      });
      return result;
    },
  });
}

function parseInput(rawInput: unknown): { query: string; toolkit?: string; limit: number } {
  const input = (rawInput ?? {}) as {
    query?: unknown;
    toolkit?: unknown;
    limit?: unknown;
  };
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const toolkit = typeof input.toolkit === "string" ? input.toolkit.trim() || undefined : undefined;
  const rawLimit = typeof input.limit === "number" ? input.limit : DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit)));
  return { query, toolkit, limit };
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function scoreTool(
  tool: { slug: string; toolkit: string; description: string; searchText: string },
  tokens: string[]
): number {
  if (tokens.length === 0) return 1;
  const slug = tool.slug.toLowerCase();
  const toolkit = tool.toolkit.toLowerCase();
  const text = tool.searchText.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (slug.includes(token)) score += 5;
    if (toolkit.includes(token)) score += 3;
    if (text.includes(token)) score += 1;
  }
  return score;
}
