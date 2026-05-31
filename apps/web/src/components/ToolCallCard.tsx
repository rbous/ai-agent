import { useEffect, useState } from "react";
import type { ToolCallIgnoredReason } from "@mini-rube/agent/events";
import { ignoredLabel, slugDisplay, toolkitOf } from "../labels";
import { getToolkitColor, getToolkitDisplayName, getToolkitIconSvg } from "../toolkit-icons";
import type { ToolCallItem } from "../state/chat-store";
import { useToolkitLogo } from "../connection-logos";

export function ToolCallCard({ call }: { call: ToolCallItem }) {
  const [open, setOpen] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const compactSearch = call.slug === "expand_tools" || call.slug === "inspect_tool_catalog";
  const toolkit = toolkitOf(call.slug);
  const toolkitSvg = toolkit ? getToolkitIconSvg(toolkit) : null;
  const toolkitLogo = useToolkitLogo(toolkit);
  const toolkitColor = toolkit ? getToolkitColor(toolkit) : "var(--muted)";
  const toolkitName = toolkit ? getToolkitDisplayName(toolkit) : "";
  const hasArgs = isPresent(call.argsPreview);
  const hasBody = hasArgs || !!call.errorMessage;

  useEffect(() => {
    if (call.status === "ok" || call.status === "error") {
      setOpen(true);
    }
  }, [call.status]);

  return (
    <div className={`tool-call tool-call-${call.status}${compactSearch ? " tool-call-search-line" : ""}`}>
      <button
        className={`tool-call-header${hasBody ? " clickable" : ""}`}
        onClick={() => hasBody && setOpen((v) => !v)}
      >
        {!compactSearch && (
          <span className="tool-call-toolkit-icon" style={{ color: toolkitColor }} title={toolkitName || toolkit}>
            {toolkitLogo && !logoFailed ? (
              <img src={toolkitLogo} alt="" onError={() => setLogoFailed(true)} />
            ) : toolkitSvg ? (
              <span dangerouslySetInnerHTML={{ __html: toolkitSvg }} />
            ) : (
              <span className="tool-call-toolkit-fallback">{(toolkit || "t").charAt(0).toUpperCase()}</span>
            )}
          </span>
        )}
        <span className="tool-call-status-icon">
          <StatusIcon call={call} />
        </span>
        <span className="tool-call-slug">{slugDisplay(call.slug)}</span>
        {toolkit && <span className="tool-call-toolkit">{toolkit}</span>}
        {call.status === "ignored" && (
          <span className="tool-call-toolkit">
            {ignoredLabel(call.ignoredReason as ToolCallIgnoredReason)}
          </span>
        )}
        {call.durationMs != null && <span className="tool-call-duration">{call.durationMs}ms</span>}
        {hasBody && <span className="tool-call-chevron">{open ? "v" : ">"}</span>}
      </button>
      {open && (
        <div className="tool-call-body">
          {hasArgs && (
            <>
              <div className="tool-call-section-label">Input</div>
              <KeyValues value={call.argsPreview} />
            </>
          )}
          {call.errorMessage && <div className="tool-call-error-msg">{call.errorMessage}</div>}
        </div>
      )}
    </div>
  );
}

function KeyValues({ value }: { value: unknown }) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return <dl className="kv"><dd>-</dd></dl>;
    return (
      <dl className="kv">
        {entries.map(([k, v]) => (
          <FragmentRow key={k} k={k} v={v} />
        ))}
      </dl>
    );
  }
  return <dl className="kv"><dd>{formatValue(value)}</dd></dl>;
}

function FragmentRow({ k, v }: { k: string; v: unknown }) {
  return (
    <>
      <dt>{formatKey(k)}</dt>
      <dd>{formatValue(v)}</dd>
    </>
  );
}

function formatKey(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return key;
  return words
    .map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "-";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v, null, 2) ?? "-";
}

function isPresent(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

function StatusIcon({ call }: { call: ToolCallItem }) {
  const s = 14;
  if (call.status === "running") {
    return (
      <svg
        width={s}
        height={s}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      >
        <path d="M21 12a9 9 0 1 1-6.219-8.56" />
      </svg>
    );
  }
  if (call.status === "ok") {
    return (
      <svg
        width={s}
        height={s}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
    );
  }
  if (call.status === "error") {
    return (
      <svg
        width={s}
        height={s}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      >
        <path d="M18 6 6 18M6 6l12 12" />
      </svg>
    );
  }
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12h8" />
    </svg>
  );
}
