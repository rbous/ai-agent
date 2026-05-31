import { tool, jsonSchema } from "ai";
import { ensureAuthConfigForToolkit, getToolkitMetadata } from "@mini-rube/composio";
import { ensureToolkitInCatalog } from "@mini-rube/tool-router";
import type { AgentEventHandler } from "./events";

/**
 * Meta-tool the model calls when the user names a service (Slack, LinkedIn,
 * Notion, etc.) that isn't currently in the catalog. Pulls the toolkit's
 * tools into the live index and registers a managed auth config so
 * request_connection can subsequently emit a connect card for it.
 *
 * Validity check is delegated to Composio: ensureAuthConfigForToolkit calls
 * composio.toolkits.get(slug) which throws on an unknown slug.
 */
export function buildDiscoverToolkitTool(args: {
  requestableToolkits: Set<string>;
  emit: AgentEventHandler;
}) {
  return tool({
    description:
      "Call this when the user names a service or integration (e.g. 'slack', 'linkedin', 'notion', 'jira') that is not in 'Connected toolkits' and not in 'Available tools this turn'. Adds that toolkit's tools to the live catalog and makes it eligible for request_connection. After this returns ok, call request_connection if the user wants to authenticate.",
    parameters: jsonSchema({
      type: "object",
      properties: {
        toolkit: {
          type: "string",
          description: "The Composio toolkit slug (lowercase, e.g. 'slack', 'linkedin', 'notion').",
        },
      },
      required: ["toolkit"],
    }),
    execute: async (rawInput: unknown) => {
      const { toolkit } = rawInput as { toolkit: string };
      const slug = toolkit.trim().toLowerCase();
      if (!slug) {
        return { ok: false, error: "Toolkit slug is required." };
      }

      try {
        await ensureAuthConfigForToolkit(slug);
        const catalog = await ensureToolkitInCatalog(slug);
        const toolCount = catalog.filter((t) => t.toolkit === slug).length;
        args.requestableToolkits.add(slug);
        const meta = getToolkitMetadata(slug);

        args.emit({
          type: "attempt-log",
          phase: "plan",
          message: `Discovered toolkit "${slug}" (${toolCount} tools indexed).`,
          data: { toolkit: slug, toolCount, name: meta?.name },
        });

        return {
          ok: true,
          toolkit: slug,
          name: meta?.name,
          toolCount,
          note:
            "Toolkit is now indexed and an auth config has been provisioned. Call request_connection next so the user can authenticate, then proceed with the original request.",
        };
      } catch (err) {
        const message = (err as Error)?.message ?? String(err);
        return {
          ok: false,
          toolkit: slug,
          error: message,
          note: `Composio rejected the slug "${slug}". Ask the user for the exact toolkit name (e.g. 'slack', not 'slack_app').`,
        };
      }
    },
  });
}
