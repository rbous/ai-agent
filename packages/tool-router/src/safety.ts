import type { Safety } from "./types";

const DESTRUCTIVE = ["DELETE", "REMOVE", "DESTROY", "PURGE", "DROP", "EMPTY_TRASH"];
const WRITE = [
  "SEND", "CREATE", "UPDATE", "APPEND", "POST", "REPLY", "FORWARD", "WRITE",
  "INSERT", "MOVE", "RENAME", "ADD", "MERGE", "CHANGE", "SET", "MARK_READ",
  "MARK_UNREAD", "ARCHIVE", "UNARCHIVE", "INVITE", "RSVP", "RESPOND", "LABEL",
  "UNLABEL", "DECLINE", "ACCEPT", "CLOSE", "REOPEN", "LOCK", "UNLOCK",
];

export function classifySafety(slug: string): Safety {
  const upper = slug.toUpperCase();
  if (DESTRUCTIVE.some((kw) => upper.includes(kw))) return "destructive";
  if (WRITE.some((kw) => upper.includes(kw))) return "write";
  return "read";
}
