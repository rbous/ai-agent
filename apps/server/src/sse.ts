import type { AgentEvent, AgentEventHandler } from "@mini-rube/agent/events";

/**
 * Server-Sent Events response that drains an agent turn's event stream to
 * the client. Returns:
 *   - `emit`: pass this as `onEvent` to `runAgentTurn`
 *   - `close`: call when the turn finishes (cleanly closes the SSE stream)
 *   - `response`: the SSE Response object to return from the route handler
 *
 * Format: standard SSE — `data: <json>\n\n` per event. Browser's EventSource
 * parses it natively.
 */
export function createSseStream(): {
  emit: AgentEventHandler;
  close: () => void;
  abort: (err?: unknown) => void;
  response: Response;
} {
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let closed = false;

  const write = (line: string) => {
    if (closed) return;
    writer.write(encoder.encode(line)).catch(() => {});
  };

  const emit: AgentEventHandler = (event: AgentEvent) => {
    write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const close = () => {
    if (closed) return;
    closed = true;
    writer.close().catch(() => {});
  };

  const abort = (err?: unknown) => {
    if (closed) return;
    closed = true;
    writer.abort(err).catch(() => {});
  };

  const response = new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });

  return { emit, close, abort, response };
}
