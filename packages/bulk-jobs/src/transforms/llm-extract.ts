import { callWorkerJson } from "../llm-client";
import type { Row } from "../types";
import type { Transform } from "./types";
import { validShape } from "./hedge";

const ITEM_PAYLOAD_CAP = 8000;

/**
 * Build a Transform that runs a per-item worker LLM with structured output.
 * One initial pass plus one repair pass when fields are missing or filled
 * with hedge sentinels ("N/A", "Not provided", ...). Returns null on
 * second failure so the runner counts the item as failed.
 */
export function llmExtractTransform(args: {
  transformPrompt: string;
  outputSchema: Record<string, string>;
  model?: string;
}): Transform {
  const { transformPrompt, outputSchema, model } = args;
  const schemaDescription = Object.entries(outputSchema)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  const initialSystem = `You are extracting structured fields from one item. ${transformPrompt}
Return ONLY a JSON object with these fields (no prose):
${schemaDescription}

Rules:
- If a field appears anywhere in the source, extract it verbatim. Re-read the source before giving up on a field.
- Never write hedge values like "Not provided", "N/A", "Unknown", or "None". If a field is truly absent from the source, use an empty string "" instead.`;

  const repairSystem = `Your previous output was incomplete: some fields were missing or filled with hedge values like "Not provided" / "N/A". Re-read the source and extract every field that appears in it. Return ONLY a JSON object matching:
${schemaDescription}
Use an empty string "" only for fields that are truly absent. No prose, no code fences.`;

  return async (item): Promise<Row | null> => {
    const userText =
      typeof item === "string" ? item : JSON.stringify(item).slice(0, ITEM_PAYLOAD_CAP);

    const first = await callWorkerJson(initialSystem, userText, { model });
    if (first && validShape(first, outputSchema)) return first;

    const repair = await callWorkerJson(repairSystem, userText, { model });
    if (repair && validShape(repair, outputSchema)) return repair;

    return null;
  };
}
