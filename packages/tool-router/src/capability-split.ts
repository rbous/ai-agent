import { callJsonLLM } from "./llm";

const SPLIT_SYSTEM = `You are a capability splitter. Split the user request into 1-4 short, clean, independent capability strings suitable for semantic search.

RULES:
- If the request has TWO distinct actions (e.g. "read X and make Y", "list X then create Y", "process X into Y"), output EXACTLY 2 capabilities.
- If the request has ONE action, output 1 capability.
- Each capability must be a short phrase (3-8 words) with a clear verb + object.
- Do NOT return the raw user message as a capability. Rephrase into clean search terms.
- Output ONLY: { "capabilities": ["...", "..."] }

EXAMPLES:
Input: "read all records from the source system and write them to a table"
Output: { "capabilities": ["list source records", "append rows to table"] }

Input: "take all files in this folder and create a table with name, university, and last job"
Output: { "capabilities": ["list files in folder", "create table with extracted data"] }

Input: "read my last 100 messages and show me the important ones"
Output: { "capabilities": ["list recent messages", "classify message importance"] }

Input: "send an email with the attached pdf"
Output: { "capabilities": ["send email with attachment"] }

Input: "schedule a calendar event tomorrow with karan"
Output: { "capabilities": ["create calendar event"] }`;

const VERB_RE = /\b(send|read|make|create|list|find|append|extract|classify|take|show|schedule|fetch|get|process|write|build)\b/i;
const SPLIT_RE = /\s+(?:and then|, then|and|then)\s+/i;
const NOISE_RE = /\b(all\s+the|all|the|my|a|an|some|this|that|these|those|its|their|in\s+this|on|for|with|about|from|into|at|by|up)\b\s*/gi;

function tokens(s: string): string[] {
  return s.trim().split(/\s+/).filter(Boolean);
}

function stripNoise(s: string): string {
  return s.replace(NOISE_RE, " ")
    .replace(/\b\w{1,2}\b\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Compound-prompt splitter. LLM does the first pass; a deterministic safety
 * net catches the case where the LLM returned the raw message and we still
 * have a compound left over.
 */
export async function splitCapabilities(message: string): Promise<string[]> {
  let capabilities: string[] = [message];

  try {
    const result = await callJsonLLM(SPLIT_SYSTEM, message, '{ "capabilities": string[] }');
    const parsed = result as { capabilities?: unknown };
    if (parsed && Array.isArray(parsed.capabilities) && parsed.capabilities.length > 0) {
      const llmCaps = (parsed.capabilities as unknown[]).filter(
        (c): c is string => typeof c === "string"
      );
      const first = llmCaps[0];
      const rephrased = !(llmCaps.length === 1 && first?.trim().toLowerCase() === message.trim().toLowerCase());
      if (first && rephrased) capabilities = llmCaps;
    }
  } catch {
    // fall through
  }

  if (capabilities.length !== 1) return capabilities;

  const cap = capabilities[0] ?? "";
  if (tokens(cap).length <= 10 || !SPLIT_RE.test(cap)) return capabilities;

  const parts = cap.split(SPLIT_RE);
  if (parts.length < 2) return capabilities;

  let left = (parts[0] ?? "").trim();
  let right = parts.slice(1).join(" and ").trim();
  const isRaw = cap.trim().toLowerCase() === message.trim().toLowerCase();
  if (isRaw) {
    left = stripNoise(left);
    right = stripNoise(right);
  }
  if (
    tokens(left).length >= 3 &&
    tokens(right).length >= 2 &&
    VERB_RE.test(left) &&
    VERB_RE.test(right)
  ) {
    return [left, right];
  }
  return capabilities;
}
