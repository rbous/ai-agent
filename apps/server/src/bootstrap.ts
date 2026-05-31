import { configureCatalog } from "@mini-rube/tool-router";
import { join } from "node:path";

/**
 * Wire app-level config. Toolkits/auth configs are discovered through
 * Composio at runtime; this app should not name provider slugs at boot.
 */
export function bootstrap(): {
  bulkMaxItems: number;
  chatModel: string;
  chatReasoningEffort: "low" | "medium" | "high" | null;
} {
  configureCatalog({
    cachePath: join(process.cwd(), "data", "tool-index.json"),
  });

  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error("Missing env var OPENROUTER_API_KEY.");
  }

  const bulkMaxItems = parsePositiveInt(process.env.BULK_MAX_ITEMS, 10000);
  const chatModel = process.env.CHAT_MODEL?.trim() || "anthropic/claude-haiku-4-5";
  const chatReasoningEffort = parseReasoningEffort(process.env.CHAT_REASONING_EFFORT);

  return { bulkMaxItems, chatModel, chatReasoningEffort };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseReasoningEffort(raw: string | undefined): "low" | "medium" | "high" | null {
  const value = raw?.trim().toLowerCase();
  if (!value) return "low";
  if (value === "off" || value === "none") return null;
  if (value === "low" || value === "medium" || value === "high") return value;
  throw new Error("Invalid CHAT_REASONING_EFFORT. Use low, medium, high, none, or off.");
}
