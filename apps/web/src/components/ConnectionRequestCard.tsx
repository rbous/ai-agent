import type { ConnectionRequestItem } from "../state/chat-store";
import { getToolkitIconSvg, getToolkitColor, getToolkitDisplayName } from "../toolkit-icons";
import { runConnectionFlow } from "../api";
import { useToolkitLogo } from "../connection-logos";
import { useState } from "react";

type Props = {
  item: ConnectionRequestItem;
  onStatusChange: (toolkit: string, status: "connecting" | "connected" | "pending" | "denied" | "failed") => void;
};

export function ConnectionRequestCard({ item, onStatusChange }: Props) {
  const [logoFailed, setLogoFailed] = useState(false);
  const svg = getToolkitIconSvg(item.toolkit);
  const logo = useToolkitLogo(item.toolkit);
  const color = getToolkitColor(item.toolkit) ?? "var(--accent)";
  const name = getToolkitDisplayName(item.toolkit);

  const handleConnect = async () => {
    onStatusChange(item.toolkit, "connecting");
    try {
      await runConnectionFlow(item.toolkit);
      onStatusChange(item.toolkit, "connected");
    } catch {
      onStatusChange(item.toolkit, "failed");
    }
  };

  return (
    <div className={`connection-card connection-card-${item.status}`}>
      <div className="connection-card-icon" style={{ color }}>
        {logo && !logoFailed ? (
          <img src={logo} alt="" onError={() => setLogoFailed(true)} />
        ) : svg ? (
          <span dangerouslySetInnerHTML={{ __html: svg }} />
        ) : (
          <span className="connection-card-fallback">{name.charAt(0)}</span>
        )}
      </div>
      <div className="connection-card-body">
        <div className="connection-card-title">
          {item.status === "connected"
            ? `Connected to ${name}`
            : item.status === "denied"
              ? `Connection denied: ${name}`
              : `Connect to ${name}`}
        </div>
        <div className="connection-card-reason">{item.reason}</div>
      </div>
      <div className="connection-card-action">
        {item.status === "pending" && (
          <div className="connection-card-actions">
            <button type="button" className="connection-card-btn" onClick={handleConnect}>
              Connect
            </button>
            <button
              type="button"
              className="connection-card-btn connection-card-btn-secondary"
              onClick={() => onStatusChange(item.toolkit, "denied")}
            >
              Deny
            </button>
          </div>
        )}
        {item.status === "connecting" && <span className="connection-card-spinner" />}
        {item.status === "connected" && <span className="connection-card-check">OK</span>}
        {item.status === "denied" && <span className="connection-card-denied">X</span>}
      </div>
    </div>
  );
}
