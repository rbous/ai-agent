/**
 * Deterministic, provider-neutral facts extracted from user text before the
 * agent runs. Keep this file free of toolkit slugs and provider URL formats.
 */

const COUNT_RE = /\b(?:last|first|top|recent)\s+(\d{1,4})\b/i;

/** "last 100 items", "first 25 records", "top 50" -> 100/25/50. */
export function detectUserRequestedCount(userText: string): number | undefined {
  const m = userText.match(COUNT_RE);
  return m ? parseInt(m[1]!, 10) : undefined;
}
