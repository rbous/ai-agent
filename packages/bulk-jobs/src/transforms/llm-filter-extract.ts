import { callWorkerJson } from "../llm-client";
import type { Row } from "../types";
import type { Transform } from "./types";
import { validShape } from "./hedge";

const ITEM_PAYLOAD_CAP = 8000;

/**
 * Combined filter + extract in a single worker LLM call per item.
 *
 * If outputSchema is provided: the LLM decides keep/skip AND extracts fields
 * in one pass — returns the schema fields on keep, {"_skip":true} on reject.
 *
 * If no outputSchema: the LLM only decides keep/skip — returns {"_keep":true}
 * or {"_skip":true}, and on keep the raw item is passed through as-is.
 */
export function llmFilterExtractTransform(args: {
  filterPrompt: string;
  transformPrompt?: string;
  outputSchema?: Record<string, string>;
  model?: string;
}): Transform {
  const { filterPrompt, transformPrompt, outputSchema, model } = args;
  const hasExtract = !!outputSchema && Object.keys(outputSchema).length > 0;

  const schemaLines = hasExtract
    ? Object.entries(outputSchema!).map(([k, v]) => `  ${k}: ${v}`).join("\n")
    : "";

  const system = hasExtract
    ? `You filter and extract fields from one item in a single pass.

FILTER CRITERION: ${filterPrompt}

First, decide if this item matches the filter criterion.
- If it does NOT match: return ONLY {"_skip": true}
- If it DOES match: extract and return ONLY a JSON object with these fields:
${schemaLines}
${transformPrompt ? `\nExtraction guidance: ${transformPrompt}` : ""}
Never write hedge values like "Not provided", "N/A", "Unknown". Use "" for truly absent fields.`
    : `You decide whether an item should be kept or skipped.

FILTER CRITERION: ${filterPrompt}

Return ONLY one of:
- {"_keep": true}  — if the item matches the criterion
- {"_skip": true}  — if it does not`;

  return async (item): Promise<Row | null> => {
    const userText =
      typeof item === "string" ? item : JSON.stringify(item).slice(0, ITEM_PAYLOAD_CAP);

    const result = await callWorkerJson(system, userText, { model });
    if (!result) return null;

    if (result._skip === true) return null;

    if (!hasExtract) {
      // Filter-only mode: pass raw item through on keep.
      return result._keep === true
        ? (typeof item === "object" && item !== null ? (item as Row) : { value: item })
        : null;
    }

    if (validShape(result, outputSchema!)) return result;

    // Repair pass: the model passed the filter but mangled the extraction.
    const repairSystem = `Your previous output was incomplete. The item passed the filter criterion. Now extract ONLY the missing/hedged fields and return a complete JSON object:
${schemaLines}
Use "" for truly absent fields. No prose, no code fences.`;
    const repair = await callWorkerJson(repairSystem, userText, { model });
    if (repair && validShape(repair, outputSchema!)) return repair;

    return null;
  };
}
