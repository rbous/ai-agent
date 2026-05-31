import { tool, jsonSchema } from "ai";
import { routeTools, type RoutedTool } from "@mini-rube/tool-router";
import type { AgentEventHandler } from "./events";

const MAX_ADDED_PER_EXPAND = 5;

export type ExpansionState = {
  /** Set by expand_tools to request a follow-up round. */
  requested: boolean;
  /** Tools added this round; the runtime merges them into the routed set. */
  added: RoutedTool[];
};

export function newExpansionState(): ExpansionState {
  return { requested: false, added: [] };
}

/**
 * The expand_tools escape hatch. Unlike v1, this does NOT abort the stream.
 * It records what was added into the shared `state` object, emits an
 * expand-tools event, and returns a "STOP" sentinel for the model. The
 * runtime detects `state.requested` after streamText finishes and runs
 * another round with the merged toolset.
 *
 * Natural-completion is fragile only if the model ignores the STOP
 * directive and keeps calling tools — which is acceptable: those extra
 * calls run normally, and we restart afterwards. No 50ms abort timer,
 * no 1.5s response timeout.
 */
export function buildExpandTool(args: {
  connectedToolkits: string[];
  alreadyRouted: Set<string>;
  state: ExpansionState;
  emit: AgentEventHandler;
  canExpand: boolean;
}) {
  return tool({
    description:
      "Use this if you need a capability that is not currently in your available tools. Provide a short natural-language description of the action you need. After calling expand_tools, STOP this turn — do not call other tools or write more text. The system will resume with the expanded toolset.",
    parameters: jsonSchema({
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Short natural-language description of the missing capability. Be specific about the action (create/read/update/delete) and the target resource type.",
        },
      },
      required: ["query"],
    }),
    execute: async (rawInput: unknown) => {
      const { query } = rawInput as { query: string };

      if (!args.canExpand) {
        args.emit({ type: "expand-tools", query, added: [], matched: false });
        return {
          added: [],
          note: "Tool expansion limit reached for this turn. Continue with the currently available tools; if they are insufficient, explain the missing capability to the user.",
        };
      }

      const r = await routeTools({ message: query, connectedToolkits: args.connectedToolkits });
      const newlyAdded: RoutedTool[] = [];
      for (const t of r.selected.slice(0, MAX_ADDED_PER_EXPAND)) {
        if (args.alreadyRouted.has(t.slug)) continue;
        newlyAdded.push(t);
      }

      if (newlyAdded.length > 0) {
        args.state.requested = true;
        args.state.added.push(...newlyAdded);
      }

      args.emit({
        type: "expand-tools",
        query,
        added: newlyAdded.map((t) => ({ slug: t.slug, toolkit: t.toolkit })),
        matched: newlyAdded.length > 0,
      });

      return {
        added: newlyAdded.map((t) => ({
          slug: t.slug,
          toolkit: t.toolkit,
          description: t.description.slice(0, 200),
        })),
        note:
          newlyAdded.length > 0
            ? "Tools added. STOP now — do not call more tools and do not write more text. The system will restart this turn with the new tools loaded."
            : "No new callable tools were found for this query. Tell the user what is missing or how to proceed differently.",
      };
    },
  });
}
