import { useCallback, useEffect, useReducer, useState } from "react";
import { ChatPanel } from "./components/ChatPanel";
import { ConnectionsBar } from "./components/ConnectionsBar";
import { InspectorDrawer } from "./components/InspectorDrawer";
import { getJobs, resetSession, type Upload } from "./api";
import { streamChat, type ChatWireMessage } from "./sse";
import { chatReducer, initialChatState } from "./state/chat-store";
import "./styles.css";

const CHAT_IDLE_TIMEOUT_MS = 120_000;

export default function App() {
  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);
  const [oauthOutcome, setOauthOutcome] = useState<null | {
    toolkit: string;
    status: "connected" | "denied" | "failed";
  }>(null);

  // The per-turn SSE closes when the turn ends, so background jobs that keep
  // running (append_rows) won't stream progress. Poll while any job is
  // active so the inline job line keeps advancing past 0/total.
  const hasActiveJob = state.timeline.some(
    (i) => i.kind === "job" && (i.status === "running" || i.status === "pending_confirmation")
  );
  useEffect(() => {
    if (!hasActiveJob) return;
    const tick = async () => {
      try {
        dispatch({ type: "jobs-sync", snapshots: await getJobs() });
      } catch {
        /* transient; next tick retries */
      }
    };
    const t = setInterval(tick, 1500);
    return () => clearInterval(t);
  }, [hasActiveJob]);

  const runTurn = useCallback(
    async (history: ChatWireMessage[], attachmentIds: string[] = []) => {
      let timeout: number | undefined;
      try {
        const abort = new AbortController();
        timeout = window.setTimeout(() => abort.abort(), CHAT_IDLE_TIMEOUT_MS);
        for await (const event of streamChat(history, { attachmentIds, signal: abort.signal })) {
          window.clearTimeout(timeout);
          timeout = window.setTimeout(() => abort.abort(), CHAT_IDLE_TIMEOUT_MS);
          dispatch({ type: "agent-event", event });
        }
        window.clearTimeout(timeout);
      } catch (err) {
        console.error("[chat] stream failed:", err);
        dispatch({
          type: "agent-event",
          event: {
            type: "text-delta",
            delta:
              "\n\n[error] The response stream stalled or failed. Please retry the message.",
          },
        });
      } finally {
        if (timeout !== undefined) window.clearTimeout(timeout);
        dispatch({ type: "turn-end" });
      }
    },
    []
  );

  const send = useCallback(
    async (text: string, attachments: Upload[]) => {
      dispatch({
        type: "user-send",
        content: text,
        attachments: attachments.map((a) => ({
          id: a.id,
          filename: a.filename,
          mimeType: a.mimeType,
        })),
      });
      dispatch({ type: "turn-start" });

      const history: ChatWireMessage[] = [
        ...state.timeline.flatMap<ChatWireMessage>((i) => {
          if (i.kind === "message") return [{ role: i.role, content: i.content }];
          if (i.kind !== "tool-call") return [];
          if (i.status === "ok") {
            return [{ role: "assistant", content: `[tool:${i.slug}] result: ${safeInline(i.resultPreview)}` }];
          }
          if (i.status === "error") {
            return [{ role: "assistant", content: `[tool:${i.slug}] error: ${i.errorMessage ?? "unknown"}` }];
          }
          return [];
        }),
        { role: "user", content: text },
      ];
      await runTurn(history, attachments.map((a) => a.id));
    },
    [runTurn, state.timeline]
  );

  const resumeSilently = useCallback(async () => {
    if (state.inFlight) return;
    dispatch({ type: "turn-start" });
    const history: ChatWireMessage[] = state.timeline.flatMap<ChatWireMessage>((i) => {
      if (i.kind === "message") return [{ role: i.role, content: i.content }];
      if (i.kind !== "tool-call") return [];
      if (i.status === "ok") {
        return [{ role: "assistant", content: `[tool:${i.slug}] result: ${safeInline(i.resultPreview)}` }];
      }
      if (i.status === "error") {
        return [{ role: "assistant", content: `[tool:${i.slug}] error: ${i.errorMessage ?? "unknown"}` }];
      }
      return [];
    });
    if (oauthOutcome) {
      history.push({
        role: "user",
        content: `(system: OAuth result for toolkit "${oauthOutcome.toolkit}" is "${oauthOutcome.status}". Continue the paused task accordingly.)`,
      });
    }
    setOauthOutcome(null);
    await runTurn(history);
  }, [oauthOutcome, runTurn, state.inFlight, state.timeline]);

  const onNewTask = useCallback(async () => {
    if (state.inFlight) return;
    try {
      await resetSession();
    } catch (err) {
      console.error("[chat] reset failed:", err);
      return;
    }
    setOauthOutcome(null);
    dispatch({ type: "reset" });
    setResetSignal((n) => n + 1);
  }, [state.inFlight]);

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-brand">
          <span className="app-logo">◆</span>
          <h1>mini-rube</h1>
          <ConnectionsBar />
        </div>
        <div className="app-header-actions">
          <button
            className="header-icon-btn"
            onClick={onNewTask}
            disabled={state.inFlight}
            title="Start a new task (clears conversation)"
            aria-label="Start a new task"
          >
            ↻
          </button>
          <button
            className={`inspector-toggle${inspectorOpen ? " active" : ""}`}
            onClick={() => setInspectorOpen((v) => !v)}
            title="Routing inspector"
          >
            Inspector
          </button>
        </div>
      </header>
      <div className="app-body">
        <ChatPanel
          state={state}
          onSend={send}
          resetSignal={resetSignal}
          onConnectionStatus={(toolkit, status) => {
            dispatch({ type: "connection-status", toolkit, status });
            if (status === "connected" || status === "denied" || status === "failed") {
              setOauthOutcome({ toolkit, status });
            } else {
              return;
            }
            void resumeSilently();
          }}
        />
        <InspectorDrawer state={state} open={inspectorOpen} onClose={() => setInspectorOpen(false)} />
      </div>
    </div>
  );
}

function safeInline(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
