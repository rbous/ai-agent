import { useEffect, useRef } from "react";
import type { Upload } from "../api";
import type { ChatState } from "../state/chat-store";
import { BulkJobCard } from "./BulkJobCard";
import { Composer } from "./Composer";
import { ConnectionRequestCard } from "./ConnectionRequestCard";
import { MessageBubble } from "./MessageBubble";
import { ToolCallCard } from "./ToolCallCard";

type Props = {
  state: ChatState;
  onSend: (text: string, attachments: Upload[]) => void;
  onConnectionStatus?: (toolkit: string, status: "pending" | "connecting" | "connected" | "denied" | "failed") => void;
  resetSignal?: number;
};

export function ChatPanel({ state, onSend, onConnectionStatus, resetSignal }: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  // Suspend input while work is still pending in this timeline.
  const hasActiveJob = state.timeline.some(
    (i) => i.kind === "job" && (i.status === "running" || i.status === "pending_confirmation")
  );
  const hasConnectingOAuth = state.timeline.some(
    (i) => i.kind === "connection-request" && i.status === "connecting"
  );
  const hasPendingOAuth = state.timeline.some(
    (i) => i.kind === "connection-request" && i.status === "pending"
  );
  const busy = state.inFlight || hasActiveJob || hasConnectingOAuth;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [state.timeline, state.activity]);

  return (
    <main className="chat-panel">
      <div className="messages">
        {state.timeline.length === 0 && (
          <div className="empty-state">
            <span className="app-logo">◆</span>
            <p>Ask me to work across connected tools.</p>
          </div>
        )}
        {state.timeline.map((item, index) => {
          const nextItem = state.timeline[index + 1];
          switch (item.kind) {
            case "message":
              return <MessageBubble key={item.id} message={item} nextItem={nextItem} />;
            case "attempt-log":
              return (
                <div key={item.id} className={`attempt-log attempt-log-${item.phase}`}>
                  <span className="attempt-log-phase">{item.phase}</span>
                  <span className="attempt-log-message">{item.message}</span>
                </div>
              );
            case "tool-call":
              return <ToolCallCard key={item.id} call={item} />;
            case "connection-request":
              return (
                <ConnectionRequestCard
                  key={item.id}
                  item={item}
                  onStatusChange={onConnectionStatus ?? (() => {})}
                />
              );
            case "job":
              return <BulkJobCard key={item.id} job={item} />;
          }
        })}
        {state.activity ? (
          <div className="activity">
            <span className="activity-dot" />
            {state.activity}
          </div>
        ) : (
          (hasActiveJob || hasPendingOAuth) && (
            <div className="activity">
              <span className="activity-dot" />
              {hasPendingOAuth ? "Waiting for OAuth connection..." : "Working on a background job..."}
            </div>
          )
        )}
        <div ref={endRef} />
      </div>

      <Composer disabled={busy} onSend={onSend} resetSignal={resetSignal} />
    </main>
  );
}
