/**
 * Worker-tier OpenRouter JSON client. Separate from tool-router's llm.ts
 * because the contract is different: worker calls use `response_format:
 * json_object`, retry up to 4 times with exponential backoff, and honour
 * `retry-after` on 429s. Per-item failure is recoverable — one bad item
 * shouldn't tank the whole job.
 */

const DEFAULT_MODEL = "openai/gpt-4o-mini";
const MAX_RETRIES = 4;
const MAX_BACKOFF_MS = 30_000;
const MAX_JITTER_MS = 400;

export type WorkerCallResult = Record<string, unknown> | null;

function pickBackoffMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(MAX_BACKOFF_MS, seconds * 1000);
    }
  }
  const exp = Math.min(20_000, 1500 * Math.pow(2, attempt));
  return exp + Math.floor(Math.random() * MAX_JITTER_MS);
}

/**
 * Call OpenRouter with JSON-mode and return the parsed object, or null on
 * unrecoverable failure. Network blips and 429/5xx are retried; other 4xx
 * fail fast (the request is malformed and won't get better).
 */
export async function callWorkerJson(
  system: string,
  user: string,
  opts: { model?: string; apiKey?: string } = {}
): Promise<WorkerCallResult> {
  const apiKey = opts.apiKey ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) return null;
  const model = opts.model ?? process.env.WORKER_MODEL ?? DEFAULT_MODEL;

  const body = JSON.stringify({
    model,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body,
      });

      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        if (attempt === MAX_RETRIES - 1) return null;
        await new Promise((r) => setTimeout(r, pickBackoffMs(attempt, res.headers.get("retry-after"))));
        continue;
      }
      if (!res.ok) return null;

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content;
      if (typeof content !== "string") return null;
      try { return JSON.parse(content); } catch { return null; }
    } catch {
      if (attempt === MAX_RETRIES - 1) return null;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  return null;
}
