import ReactMarkdown from "react-markdown";
import type { MessageItem, TimelineItem } from "../state/chat-store";

export function MessageBubble({ message, nextItem }: { message: MessageItem; nextItem?: TimelineItem }) {
  if (!message.content && !message.attachments?.length) return null;
  if (message.role === "assistant") {
    return (
      <div className="msg-assistant">
        <ReactMarkdown>{message.content}</ReactMarkdown>
      </div>
    );
  }
  return (
    <div className="bubble-user-group">
      {message.attachments && message.attachments.length > 0 && (
        <div className="bubble-attachments">
          {message.attachments.map((a) => (
            <span key={a.id} className="bubble-attachment">
              <PaperclipIcon />
              <span className="bubble-attachment-name">{a.filename}</span>
            </span>
          ))}
        </div>
      )}
      {message.content && <div className="bubble-user">{message.content}</div>}
    </div>
  );
}

function PaperclipIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}
