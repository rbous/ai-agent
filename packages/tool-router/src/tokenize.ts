const STOPWORDS = new Set(["a", "an", "the", "of", "for", "in", "on", "to", "by"]);

/**
 * Shared tokenization for queries and slugs. Splits SNAKE_CASE, kebab-case,
 * and camelCase; lowercases; strips possessives + punctuation + stopwords;
 * drops length-1 tokens.
 */
export function searchTokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9_\-\s]+/g, " ")
    .split(/[\s_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Loose overlap: identical, or one is a length->=4 prefix of the other.
 * Catches "repo" / "repository" and "auth" / "authenticated" without a
 * full stemmer.
 */
export function tokensOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  return min >= 4 && (a.startsWith(b) || b.startsWith(a));
}
