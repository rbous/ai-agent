import type { AgentEvent } from "@mini-rube/agent/events";

/**
 * Minimal wire shape for the chat history. The server accepts the AI SDK
 * `CoreMessage` shape; we re-declare a narrow subset here so the web
 * bundle doesn't import the entire `ai` package just for a type.
 */
export type ChatWireMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

/**
 * POST messages to /api/chat and consume the SSE response as an
 * AsyncIterable of typed AgentEvents.
 *
 * EventSource only does GET, and we need to POST a message history, so we
 * use fetch + manual SSE parsing. The frame format is the standard
 * "data: <json>\n\n" the server's createSseStream emits.
 */
export async function* streamChat(
  messages: ChatWireMessage[],
  options?: { attachmentIds?: string[]; signal?: AbortSignal }
): AsyncIterable<AgentEvent> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    signal: options?.signal,
    body: JSON.stringify({ messages, attachmentIds: options?.attachmentIds ?? [] }),
  });
  if (!res.ok || !res.body) throw new Error(`chat: ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by a blank line.
    let i: number;
    while ((i = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const event = parseFrame(frame);
      if (event) yield event;
    }
  }
}

function parseFrame(frame: string): AgentEvent | null {
  // We only ever send single-line `data: <json>` frames.
  const line = frame.split("\n").find((l) => l.startsWith("data:"));
  if (!line) return null;
  const json = line.slice(5).trim();
  if (!json) return null;
  try {
    return JSON.parse(json) as AgentEvent;
  } catch {
    return null;
  }
}
