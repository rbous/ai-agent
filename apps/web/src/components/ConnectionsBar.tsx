import { useEffect, useState } from "react";
import { getConnections, type ConnectionStatus } from "../api";
import { getToolkitColor, getToolkitDisplayName, getToolkitIconSvg } from "../toolkit-icons";

export function ConnectionsBar() {
  const [status, setStatus] = useState<ConnectionStatus>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [brokenLogos, setBrokenLogos] = useState<Record<string, true>>({});

  const refresh = async () => {
    try {
      setStatus(await getConnections());
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    void refresh();
    window.addEventListener("mini-rube:connections-changed", refresh);
    const poll = window.setInterval(() => {
      void refresh();
    }, 10_000);
    return () => {
      window.removeEventListener("mini-rube:connections-changed", refresh);
      window.clearInterval(poll);
    };
  }, []);

  const handleDisconnect = async (toolkit: string) => {
    setBusy(toolkit);
    try {
      const r = await fetch(`/api/disconnect/${encodeURIComponent(toolkit)}`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (!r.ok) throw new Error((await r.json())?.error ?? `disconnect: ${r.status}`);
      setOpen(null);
      await refresh();
      window.dispatchEvent(new CustomEvent("mini-rube:connections-changed"));
    } catch (err) {
      console.error(err);
    } finally {
      setBusy(null);
    }
  };

  const entries = Object.entries(status).filter(([, s]) => s.connected);
  if (entries.length === 0) return <div className="connections-bar" aria-label="No connected apps" />;

  return (
    <div className="connections-bar" aria-label="Connected apps">
      {entries.map(([toolkit, s]) => {
        const name = s.name || getToolkitDisplayName(toolkit);
        const svg = getToolkitIconSvg(toolkit);
        const color = getToolkitColor(toolkit);
        return (
          <div className="connection-icon-wrap" key={toolkit}>
            <button
              type="button"
              className="connection-icon-btn"
              title={name}
              aria-label={name}
              onClick={() => setOpen((v) => (v === toolkit ? null : toolkit))}
              style={{ color }}
            >
              {s.logo && !brokenLogos[toolkit] ? (
                <img src={s.logo} alt="" onError={() => setBrokenLogos((prev) => ({ ...prev, [toolkit]: true }))} />
              ) : svg ? (
                <span dangerouslySetInnerHTML={{ __html: svg }} />
              ) : (
                <span className="connection-icon-fallback">{name.charAt(0)}</span>
              )}
            </button>
            {open === toolkit && (
              <div className="connection-popover">
                <div className="connection-popover-title">{name}</div>
                <div className="connection-popover-sub">Connected</div>
                <button
                  type="button"
                  className="connection-popover-disconnect"
                  disabled={busy === toolkit}
                  onClick={() => handleDisconnect(toolkit)}
                >
                  {busy === toolkit ? "Disconnecting" : "Disconnect"}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
