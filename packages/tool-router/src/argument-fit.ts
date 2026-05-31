import { searchTokens, tokensOverlap } from "./tokenize";

function requiredInputNames(inputParameters: unknown): string[] {
  const params = inputParameters as { required?: unknown } | null;
  return Array.isArray(params?.required)
    ? (params.required.filter((k): k is string => typeof k === "string"))
    : [];
}

/**
 * Schema-driven tiebreaker. Among similarly-scored tools, prefer the one
 * whose required inputs the user likely supplied. Pushes a terse "create
 * repo" toward a personal-repo tool over org/template variants without
 * naming any slug in code.
 *
 * Returns a value roughly in [-1, 0.5]; the router multiplies by a global
 * weight constant.
 */
export function argumentFitScore(
  queryTokens: string[],
  inputParameters: unknown
): number {
  const required = requiredInputNames(inputParameters);
  if (required.length === 0) return 0.1;

  let score = 0.2 - Math.min(required.length, 6) * 0.05;
  for (const name of required) {
    const fieldTokens = searchTokens(name);
    const mentioned =
      fieldTokens.length > 0 &&
      fieldTokens.every((ft) =>
        queryTokens.some((qt) => tokensOverlap(qt, ft))
      );
    if (mentioned) {
      score += 0.08;
      continue;
    }

    const field = fieldTokens.join("_");
    const isCreativeName = /^(name|title|subject|body|description|content)$/.test(field);
    const needsExternalIdentifier =
      fieldTokens.includes("id") ||
      fieldTokens.includes("owner") ||
      fieldTokens.includes("org") ||
      fieldTokens.includes("organization") ||
      fieldTokens.includes("template") ||
      fieldTokens.includes("repo") ||
      fieldTokens.includes("repository") ||
      fieldTokens.includes("path") ||
      fieldTokens.includes("email") ||
      fieldTokens.includes("url") ||
      fieldTokens.includes("urls") ||
      fieldTokens.includes("uri") ||
      fieldTokens.includes("link") ||
      fieldTokens.includes("account") ||
      fieldTokens.includes("accounts");

    if (isCreativeName) score += 0.02;
    else if (needsExternalIdentifier) score -= 0.35;
    else score -= 0.12;
  }
  return Math.max(-1, Math.min(0.5, score));
}
