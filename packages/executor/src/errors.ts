import type { ExecError } from "./types";

function pick(err: unknown, k: string): unknown {
  if (err && typeof err === "object" && k in err) {
    return (err as Record<string, unknown>)[k];
  }
  return undefined;
}

/**
 * Map an unknown thrown value into a typed ExecError. Each branch carries a
 * hint string aimed at an LLM caller — "ask the user to connect X", "resolve
 * the email first", etc. — so the agent can recover without parsing prose.
 */
export function classifyError(err: unknown, toolSlug: string): ExecError {
  const msg = (pick(err, "message") as string | undefined) ?? String(err);
  const lower = msg.toLowerCase();
  const cause = pick(err, "cause") as Record<string, unknown> | undefined;
  const status = ((pick(err, "status") ?? (cause && pick(cause, "status"))) as number | undefined);
  const code = pick(err, "code") as string | undefined;
  const toolkit = toolSlug.split("_")[0]?.toLowerCase() ?? "the connected toolkit";

  if (
    status === 401 ||
    code === "AUTH_REQUIRED" ||
    /auth(orization)?|unauthorized|no.*active.*connection|not.*connected/.test(lower)
  ) {
    return {
      code: /expired|reauth/.test(lower) ? "AUTH_EXPIRED" : "AUTH_MISSING",
      message: msg,
      recoverable: true,
      hint: `Ask the user to connect ${toolkit}.`,
    };
  }
  if (status === 413 || /payload.?too.?large|response.*too.?large|too.?large.*payload/.test(lower)) {
    return {
      code: "PAYLOAD_TOO_LARGE",
      message: msg,
      recoverable: true,
      hint: "The response exceeded the size limit. Retry with fewer results (smaller max_results/limit), apply a date range filter, remove full-payload/verbose flags, or use per-item reads in a bulk job instead of fetching everything at once.",
    };
  }
  if (status === 429 || /rate.?limit|too many requests/.test(lower)) {
    return {
      code: "RATE_LIMITED",
      message: msg,
      recoverable: true,
      hint: "Wait briefly and retry; reduce parallelism.",
    };
  }
  if (
    status === 404 ||
    /tool.*not.*found|unknown.*tool|no.*such.*tool|unable to retrieve tool/.test(lower)
  ) {
    return {
      code: "TOOL_NOT_FOUND",
      message: msg,
      recoverable: false,
      hint: "The tool slug is invalid or unavailable.",
    };
  }
  if (/required|missing.*argument|missing.*field|must provide/.test(lower)) {
    const field = lower.match(/['"`]([a-z0-9_]+)['"`]/)?.[1];
    return {
      code: "MISSING_REQUIRED_ARGUMENT",
      message: msg,
      recoverable: true,
      hint: field
        ? `Argument '${field}' is required. If the user gave only a name or vague reference, resolve it first via a search/list tool.`
        : "A required argument is missing. Resolve names to structured IDs first.",
    };
  }
  if (status === 400 || /invalid|bad.?request|validation/.test(lower)) {
    return {
      code: "BAD_ARGUMENTS",
      message: msg,
      recoverable: true,
      hint: /email/.test(lower)
        ? "Resolve the person's email first via a contact/search tool. If no such tool is available, call expand_tools('search contacts by name to find email')."
        : "Inspect the tool's schema and provide valid argument shapes.",
    };
  }
  if (status === 408 || /timeout|timed out/.test(lower)) {
    return { code: "TIMEOUT", message: msg, recoverable: true };
  }
  if (
    (status != null && status >= 500) ||
    /upstream|server error|internal error|5\d\d/.test(lower)
  ) {
    return { code: "UPSTREAM_ERROR", message: msg, recoverable: true };
  }
  return { code: "UNKNOWN", message: msg, recoverable: false };
}

/**
 * Composio sometimes throws with the real cause buried in `cause`, `response`,
 * `body`, or `errorDetails`. Dump everything we can find so debugging doesn't
 * require stepping into the SDK.
 */
export function dumpRawError(toolSlug: string, err: unknown): void {
  try {
    const e = err as Record<string, unknown>;
    const dump = {
      message: e.message,
      name: e.name,
      code: e.code,
      status: e.status,
      statusCode: e.statusCode,
      cause: e.cause,
      response: e.response,
      body: e.body,
      errorDetails: e.errorDetails,
      data: e.data,
    };
    console.error(`[executor] ${toolSlug} raw error:`, JSON.stringify(dump, null, 2));
  } catch {
    console.error(`[executor] ${toolSlug} raw error (stringify failed):`, err);
  }
}
