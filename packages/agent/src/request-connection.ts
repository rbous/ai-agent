import { tool, jsonSchema } from "ai";
import type { AgentEventHandler } from "./events";

/**
 * Meta-tool the model calls when it determines a toolkit must be connected
 * before proceeding. Emits a request-connection event that the UI renders
 * as an inline connect card in the chat timeline.
 */
export function buildRequestConnectionTool(args: {
  connectedToolkits: string[];
  allowedToolkits: Set<string>;
  emit: AgentEventHandler;
}) {
  return tool({
    description:
      "Call this when you need a toolkit that is not currently connected. The UI will show the user a connect button inline. After calling this, tell the user you need the connection and wait for them to connect.",
    parameters: jsonSchema({
      type: "object",
      properties: {
        toolkit: {
          type: "string",
          description: "The toolkit slug (e.g. from missingConnections or expand_tools results).",
        },
        reason: {
          type: "string",
          description: "Brief explanation of why this toolkit is needed for the current task.",
        },
      },
      required: ["toolkit", "reason"],
    }),
    execute: async (rawInput: unknown) => {
      const { toolkit, reason } = rawInput as { toolkit: string; reason: string };
      const slug = toolkit.trim().toLowerCase();

      if (args.connectedToolkits.includes(slug)) {
        return { alreadyConnected: true, toolkit: slug };
      }
      if (!args.allowedToolkits.has(slug)) {
        return {
          alreadyConnected: false,
          rejected: true,
          toolkit: slug,
          note: `Toolkit "${slug}" is not yet known to the catalog. Call discover_toolkit first to index it, then retry request_connection.`,
          allowedToolkits: [...args.allowedToolkits],
        };
      }

      args.emit({ type: "request-connection", toolkit: slug, reason });

      return {
        alreadyConnected: false,
        toolkit: slug,
        note: "A connect button has been shown to the user. Wait for them to complete the OAuth flow before attempting to use this toolkit's tools.",
      };
    },
  });
}
