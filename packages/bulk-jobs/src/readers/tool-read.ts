import { executeTool, type SafetyLookup } from "@mini-rube/executor";
import { getCatalog } from "@mini-rube/tool-router";
import { extractTextFromDrive } from "./drive-text";
import type { Reader } from "./types";

/**
 * Build a Reader that calls a Composio tool to enrich each item. Required
 * args are resolved from the item's fields via best-effort key variations
 * (snake/camel, `id`/`number`, etc.). For Drive download tools, the raw
 * response is dispatched through MIME-aware text extraction so the
 * transform stage gets plain text instead of a base64 blob.
 */
export function toolReadReader(args: {
  toolSlug: string;
  safetyLookup?: SafetyLookup;
}): Reader {
  return async (item, ctx) => {
    const catalog = await getCatalog();
    const tool = catalog.find((t) => t.slug === args.toolSlug);
    if (!tool) return { ok: false, error: `read tool '${args.toolSlug}' not in catalog` };

    const mismatch = checkDescriptionMimeMismatch(args.toolSlug, tool.description, item);
    if (mismatch) return { ok: false, error: mismatch };

    const required =
      (tool.inputParameters as { required?: string[] } | null)?.required ?? [];
    const callArgs: Record<string, unknown> = {};
    for (const field of required) {
      const value = resolveField(item, field);
      if (value === undefined) {
        return { ok: false, error: `cannot resolve required arg '${field}' from item` };
      }
      callArgs[field] = value;
    }

    let r = await executeTool(
      {
        toolSlug: args.toolSlug,
        userId: ctx.userId,
        args: callArgs,
        options: { signal: ctx.signal },
      },
      args.safetyLookup
    );

    if (!r.ok) {
      const desc = (tool.description ?? "").trim().slice(0, 400);
      const opHint = /(operation)/i.test(args.toolSlug) || /(long-running operations?)/i.test(tool.description ?? "")
        ? " This looks like an operation-based downloader; supply its required operation identifier from a prior operation-creation step."
        : "";
      const suffix = desc
        ? ` | tool description: "${desc}". If this doesn't match the item type, pick a different readToolSlug.`
        : "";
      return { ok: false, error: `${r.error.message}${opHint}${suffix}` };
    }

    if (args.toolSlug.includes("DOWNLOAD_FILE")) {
      return { ok: true, content: await extractTextFromDrive(r.data) };
    }
    return { ok: true, content: r.data };
  };
}

function checkDescriptionMimeMismatch(
  toolSlug: string,
  description: string | undefined,
  item: unknown
): string | null {
  if (!description || !item || typeof item !== "object") return null;
  const mime =
    (item as Record<string, unknown>).mimeType ??
    (item as Record<string, unknown>).mime_type;
  if (typeof mime !== "string") return null;

  const products: Array<{ keywords: RegExp; mimePrefix: string }> = [
    { keywords: /\b(google\s+docs?|google\s+document)\b/i, mimePrefix: "application/vnd.google-apps.document" },
    { keywords: /\b(google\s+sheets?|spreadsheet)\b/i, mimePrefix: "application/vnd.google-apps.spreadsheet" },
    { keywords: /\b(google\s+slides?|presentation)\b/i, mimePrefix: "application/vnd.google-apps.presentation" },
    { keywords: /\bgoogle\s+forms?\b/i, mimePrefix: "application/vnd.google-apps.form" },
  ];

  for (const p of products) {
    if (p.keywords.test(description) && !mime.startsWith(p.mimePrefix)) {
      return (
        `read tool '${toolSlug}' is scoped to ${p.mimePrefix.replace("application/vnd.google-apps.", "google ")} ` +
        `files per its description; this item's mimeType is '${mime}'. ` +
        `Pick a more general file-content tool (e.g. a Drive *DOWNLOAD_FILE) as perItem.readToolSlug. ` +
        `Tool description: "${description.trim().slice(0, 300)}".`
      );
    }
  }
  return null;
}

function resolveField(item: unknown, field: string): unknown {
  if (!item || typeof item !== "object") return undefined;
  const o = item as Record<string, unknown>;
  if (field in o) return o[field];

  const nestedDirect = findNestedField(o, field);
  if (nestedDirect !== undefined) return nestedDirect;

  const variants = [
    field.toLowerCase(),
    field.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
    field.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()),
    "id",
    "number",
  ];
  for (const v of variants) {
    if (v in o) return o[v];
    const nested = findNestedField(o, v);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function findNestedField(value: unknown, key: string, depth = 0): unknown {
  if (!value || typeof value !== "object" || depth > 3) return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const hit = findNestedField(entry, key, depth + 1);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  const o = value as Record<string, unknown>;
  if (key in o) return o[key];
  for (const v of Object.values(o)) {
    const hit = findNestedField(v, key, depth + 1);
    if (hit !== undefined) return hit;
  }
  return undefined;
}
