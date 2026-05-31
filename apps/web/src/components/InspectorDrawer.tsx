import type { ChatState } from "../state/chat-store";
import { RoutingTracePanel } from "./RoutingTracePanel";

type Props = {
  state: ChatState;
  open: boolean;
  onClose: () => void;
};

export function InspectorDrawer({ state, open, onClose }: Props) {
  return (
    <>
      {open && <div className="drawer-scrim" onClick={onClose} />}
      <aside className={`inspector-drawer${open ? " open" : ""}`} aria-hidden={!open}>
        <div className="drawer-head">
          <h3>Inspector</h3>
          <button className="drawer-close" onClick={onClose} title="Close">
            ✕
          </button>
        </div>

        <section>
          <h4>Routing</h4>
          <RoutingTracePanel trace={state.routingTrace} />
        </section>

        {state.expandQueries.length > 0 && (
          <section>
            <h4>Expansions</h4>
            <ul className="expand-list">
              {state.expandQueries.map((q, i) => (
                <li key={i} className={q.matched ? "" : "no-match"}>
                  {q.matched ? "✓" : "○"} {q.query}
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </>
  );
}
