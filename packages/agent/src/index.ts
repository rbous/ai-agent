export { runAgentTurn, type RunAgentTurnInput } from "./runtime";
export { buildSystemPrompt, type Attachment, type MissingConnection } from "./prompts/system";
export { RULES, renderRules, type Rule } from "./prompts/rules";
export { compactToolInputSchema } from "./compact-schema";
export { detectUserRequestedCount } from "./input-heuristics";
export { lastUserMessageText, recentContextString, truncatePreview } from "./message-utils";

// Event types live in their own subpath: @mini-rube/agent/events
// so the web frontend can import them without pulling in Node deps.
export type {
  AgentEvent,
  AgentEventHandler,
  RoutingTraceEntry,
  MissingConnection as EventMissingConnection,
  ExecErrorShape,
  ToolCallIgnoredReason,
} from "./events";
