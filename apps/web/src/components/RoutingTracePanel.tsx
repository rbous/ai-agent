import { useState } from "react";
import { runConnectionFlow } from "../api";
import type { RoutingTrace } from "../state/chat-store";
import { slugDisplay } from "../labels";

export function RoutingTracePanel({ trace }: { trace: RoutingTrace | null }) {
  const [busy, setBusy] = useState<string | null>(null);

  const handleConnect = async (toolkit: string) => {
    setBusy(toolkit);
    try {
      await runConnectionFlow(toolkit);
    } catch (err) {
      console.error(err);
    } finally {
      setBusy(null);
    }
  };

  if (!trace) return <div className="panel-empty">No routing trace yet.</div>;
  return (
    <div className="routing-trace">
      {trace.capabilities.length > 0 && (
        <div className="trace-section">
          <h4>Capabilities</h4>
          <ul>
            {trace.capabilities.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="trace-section">
        <h4>Selected tools</h4>
        <ul>
          {trace.selected.map((t) => (
            <li key={t.slug}>
              <span className="trace-source">{t.source}</span>
              <span className="trace-slug">{slugDisplay(t.slug)}</span>
              <span className="trace-score">{t.score.toFixed(3)}</span>
            </li>
          ))}
        </ul>
      </div>

      {trace.missingConnections.length > 0 && (
        <div className="trace-section">
          <h4>Missing connections</h4>
          <ul>
            {trace.missingConnections.map((m) => (
              <li key={m.toolkit}>
                <span className="trace-slug">{m.toolkit}</span>
                <button
                  type="button"
                  className="trace-connect"
                  disabled={busy === m.toolkit}
                  onClick={() => handleConnect(m.toolkit)}
                >
                  {busy === m.toolkit ? "Connecting" : "Connect"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
