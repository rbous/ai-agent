import { useRef, useState, useEffect } from "react";
import { deleteUpload, listUploads, uploadFile, type Upload } from "../api";

type Props = {
  disabled?: boolean;
  onSend: (text: string, attachments: Upload[]) => void;
  /** Bumped by the parent on session reset; re-hydrates upload chips. */
  resetSignal?: number;
};

export function Composer({ disabled, onSend, resetSignal }: Props) {
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Hydrate any session-scoped uploads on mount, and re-hydrate after a reset
  // so stale chips don't reference files the server has already deleted.
  useEffect(() => {
    void listUploads().then(setUploads).catch(() => undefined);
  }, [resetSignal]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = parseInt(getComputedStyle(el).lineHeight, 10) || 20;
    el.style.height = `${Math.min(el.scrollHeight, lineHeight * 8)}px`;
  }, [text]);

  const submit = () => {
    const t = text.trim();
    if (!t || disabled) return;
    onSend(t, uploads);
    setText("");
    // Attachments are message-scoped: clear chips so they're not re-sent on
    // the next turn. The server still has the file on disk until the session
    // ends or the user re-uploads.
    setUploads([]);
  };

  const handleFile = async (file: File) => {
    setUploading(true);
    try {
      const u = await uploadFile(file);
      setUploads((prev) => [u, ...prev]);
    } catch (err) {
      console.error("upload failed", err);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const handleRemove = async (id: string) => {
    const prev = uploads;
    setUploads((p) => p.filter((u) => u.id !== id));
    try {
      await deleteUpload(id);
    } catch (err) {
      console.error("delete upload failed", err);
      setUploads(prev);
    }
  };

  return (
    <div className="composer">
      <div className="composer-field">
        {uploads.length > 0 && (
          <div className="attachment-chips">
            {uploads.map((u) => (
              <span key={u.id} className="attachment-chip" title={`${u.filename} (${formatBytes(u.size)})`}>
                <PaperclipIcon />
                <span className="attachment-chip-name">{u.filename}</span>
                <button
                  type="button"
                  className="attachment-chip-x"
                  title="Remove attachment"
                  onClick={() => void handleRemove(u.id)}
                >
                  <CloseIcon />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={disabled ? "Working…" : "Ask anything…"}
          disabled={disabled}
          rows={1}
          style={{ overflowY: "auto", resize: "none" }}
        />
        <input
          ref={fileInput}
          type="file"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
          }}
        />
        <button
          type="button"
          className="icon-btn"
          title="Attach file"
          disabled={uploading || disabled}
          onClick={() => fileInput.current?.click()}
        >
          {uploading ? <Spinner /> : <PaperclipIcon />}
        </button>
      </div>
      <button type="button" className="send-btn" onClick={submit} disabled={disabled || !text.trim()} title="Send">
        <SendIcon />
      </button>
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function PaperclipIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" />
    </svg>
  );
}

function Spinner() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite" }}>
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}
