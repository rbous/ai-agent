import type { CoreMessage } from "ai";

function markdownToRouterText(input: string): string {
  return input
    // ```lang ... ``` -> keep code content
    .replace(/```[a-z0-9_-]*\n([\s\S]*?)```/gi, "$1")
    // `code` -> code
    .replace(/`([^`]+)`/g, "$1")
    // [label](url) -> label url
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 $2")
    // headings, quotes, list markers
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    // table pipes and emphasis clutter
    .replace(/\|/g, " ")
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function messageText(content: CoreMessage["content"]): string {
  if (typeof content === "string") return markdownToRouterText(content);
  if (Array.isArray(content)) {
    return markdownToRouterText(
      content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join(" ")
    );
  }
  return "";
}

/** Extract the user's most recent message text as a single string. */
export function lastUserMessageText(messages: CoreMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    const text = messageText(m.content);
    if (text) return text;
  }
  return "";
}

/**
 * Build a "recent context" blob the router can use when the latest message
 * is too short to embed meaningfully. Walks every prior user message and
 * prefers substantive (>=8 token) ones — short follow-ups like "?" or
 * "do it" shouldn't push the actual task out of the routing window.
 */
export function recentContextString(messages: CoreMessage[]): string {
  const prior: string[] = [];
  for (let i = messages.length - 2; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    const text = messageText(m.content);
    if (text) prior.unshift(text);
  }
  const substantive = prior.filter(
    (t) => t.trim().split(/\s+/).filter(Boolean).length >= 8
  );
  return (substantive.length > 0 ? substantive : prior).slice(-2).join("\n");
}

export function truncatePreview(value: unknown, max: number): unknown {
  try {
    const s = JSON.stringify(value);
    if (s.length <= max) return value;
    return s.slice(0, max) + "...[truncated]";
  } catch {
    return String(value).slice(0, max);
  }
}
