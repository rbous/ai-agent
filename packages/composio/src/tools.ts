import { composio } from "./client";

/**
 * Raw Composio tool listing for a set of toolkits. Used by the catalog
 * builder in @mini-rube/tool-router. Do NOT use this in the chat loop —
 * the agent should only see routed tools, never the full catalog.
 */
export async function getRawTools(toolkits: string[], limit = 2000) {
  const slugs = await listToolSlugsByToolkit(toolkits, limit);
  if (slugs.length === 0) return [];

  // `tools` mode in Composio returns transformed schemas and bypasses
  // toolkit pagination caps; chunk to avoid oversized query payloads.
  const CHUNK = 150;
  const merged: unknown[] = [];
  for (let i = 0; i < slugs.length; i += CHUNK) {
    const chunk = slugs.slice(i, i + CHUNK);
    const tools = await composio.tools.getRawComposioTools({ tools: chunk });
    merged.push(...tools);
  }
  return merged;
}

export async function getRawToolBySlug(slug: string) {
  const results = await composio.tools.getRawComposioTools({ tools: [slug] });
  return results[0] ?? null;
}

/**
 * Thin pass-through to the Composio SDK. Errors are surfaced raw — no
 * classification, no retry, no pagination. Use @mini-rube/executor for
 * the smart wrapper.
 */
export async function rawExecute(
  toolName: string,
  userId: string,
  args: Record<string, unknown> = {}
) {
  return composio.tools.execute(toolName, {
    userId,
    dangerouslySkipVersionCheck: true,
    arguments: args,
  });
}

type ToolListPage = {
  items?: Array<{ slug?: string }>;
  next_cursor?: string | null;
  nextCursor?: string | null;
};

type ComposioPrivateClient = {
  client: {
    tools: {
      list: (filters: Record<string, unknown>) => Promise<ToolListPage>;
    };
  };
};

async function listToolSlugsByToolkit(toolkits: string[], limit: number): Promise<string[]> {
  const c = composio as unknown as ComposioPrivateClient;
  const bySlug = new Set<string>();

  for (const toolkit of toolkits) {
    let cursor: string | undefined;
    do {
      const page = await c.client.tools.list({
        toolkit_slug: toolkit,
        limit: Math.min(Math.max(limit, 50), 1000),
        ...(cursor ? { cursor } : {}),
      });
      for (const item of page.items ?? []) {
        if (item.slug) bySlug.add(item.slug);
      }
      const next = page.next_cursor ?? page.nextCursor ?? null;
      cursor = next ?? undefined;
    } while (cursor);
  }

  return [...bySlug];
}
