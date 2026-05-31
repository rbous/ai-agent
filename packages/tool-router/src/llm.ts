/**
 * Minimal OpenRouter JSON-out client used by capability splitting and
 * prerequisite expansion. Kept dependency-free; the agent loop uses the
 * AI SDK separately.
 *
 * One repair attempt on JSON parse failure — that's the entire retry policy.
 */
const DEFAULT_MODEL = "anthropic/claude-haiku-4-5";

function stripJsonFence(content: string): string {
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
  if (fenced) return fenced[1]!.trim();
  return trimmed;
}

async function rawCall(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string | null> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      // Capability splitting and prereq expansion are structural extraction,
      // not generation. Default sampling (~1.0) makes them non-deterministic
      // turn-to-turn — the same "schedule with <name>" prompt emits a contact
      // lookup some runs and not others. Pin low so routing is stable.
      temperature: 0,
      // These outputs are tiny (a few short phrases / a slug list). Without a
      // cap, OpenRouter reserves the model's full default ceiling (~64k),
      // which both wastes budget headroom and triggers 402 "requires more
      // credits" rejections that silently degrade routing to no-prereqs.
      max_tokens: 1024,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
    error?: { message?: string };
  };
  // Surface boundary failures instead of silently returning null — a 402
  // (insufficient credits) or 429 here otherwise degrades routing to
  // no-capabilities/no-prereqs with no signal anywhere.
  if (!res.ok) {
    console.warn(`[router-llm] OpenRouter ${res.status}: ${json.error?.message ?? "request failed"}`);
    return null;
  }
  return json.choices?.[0]?.message?.content ?? null;
}

export async function callJsonLLM(
  systemPrompt: string,
  userPrompt: string,
  schemaDescription: string
): Promise<unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return null;
  const model = process.env.ROUTER_MODEL ?? process.env.CHAT_MODEL ?? DEFAULT_MODEL;

  const content = await rawCall(model, apiKey, systemPrompt, userPrompt);
  if (content == null) return null;
  try {
    return JSON.parse(stripJsonFence(content));
  } catch {
    const repair = await rawCall(
      model,
      apiKey,
      `Your previous output failed to parse. Return ONLY valid JSON matching: ${schemaDescription}. No prose.`,
      `${userPrompt}\n\nPrevious broken output:\n${content}`
    );
    if (repair == null) return null;
    try { return JSON.parse(stripJsonFence(repair)); } catch { return null; }
  }
}
