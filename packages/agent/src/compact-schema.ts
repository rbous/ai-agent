/**
 * Compact a raw Composio JSON Schema into a model-friendly shape: cap depth,
 * cap property count, truncate description strings, cap enum length, cap
 * union variants. Routed tools' input schemas are pasted into the system
 * prompt; without this, a single multi-hundred-field schema blows the
 * context window.
 */

type JsonObject = Record<string, unknown>;

const MAX_DEPTH = 4;
const MAX_PROPERTIES = 24;
const MAX_STRING_LENGTH = 160;
const MAX_ENUM_VALUES = 20;
const MAX_UNION_VARIANTS = 6;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shortString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length > MAX_STRING_LENGTH ? value.slice(0, MAX_STRING_LENGTH) : value;
}

function shortStringList(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value
    .filter((item): item is string => typeof item === "string")
    .slice(0, max);
  return list.length > 0 ? list : undefined;
}

function copySimpleField(source: JsonObject, target: JsonObject, key: string) {
  const v = source[key];
  if (typeof v === "boolean" || typeof v === "number") target[key] = v;
  else if (typeof v === "string") target[key] = shortString(v);
}

const COPY_KEYS = [
  "format",
  "pattern",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
];

function compactNode(schema: unknown, depth: number): JsonObject | undefined {
  if (!isRecord(schema)) return undefined;

  const out: JsonObject = {};
  const type = schema.type;
  if (typeof type === "string") out.type = type;
  else if (Array.isArray(type)) {
    const t = type.filter((v): v is string => typeof v === "string").slice(0, 4);
    if (t.length > 0) out.type = t;
  }

  const title = shortString(schema.title);
  if (title) out.title = title;
  const description = shortString(schema.description);
  if (description) out.description = description;

  for (const key of COPY_KEYS) copySimpleField(schema, out, key);

  const enumValues = shortStringList(schema.enum, MAX_ENUM_VALUES);
  if (enumValues) out.enum = enumValues;

  if (depth >= MAX_DEPTH) {
    if (!out.type) out.type = "object";
    if (out.type === "object") out.additionalProperties = true;
    return out;
  }

  if (isRecord(schema.properties)) {
    const properties: JsonObject = {};
    for (const [name, propSchema] of Object.entries(schema.properties).slice(0, MAX_PROPERTIES)) {
      const p = compactNode(propSchema, depth + 1);
      if (p) properties[name] = p;
    }
    out.properties = properties;
    if (!out.type) out.type = "object";

    const names = new Set(Object.keys(properties));
    const required = shortStringList(schema.required, MAX_PROPERTIES)?.filter((n) => names.has(n));
    if (required && required.length > 0) out.required = required;
  }

  const items = compactNode(schema.items, depth + 1);
  if (items) out.items = items;

  if (schema.additionalProperties === true) out.additionalProperties = true;
  else if (isRecord(schema.additionalProperties)) {
    const a = compactNode(schema.additionalProperties, depth + 1);
    if (a) out.additionalProperties = a;
  }

  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const variants = schema[key];
    if (!Array.isArray(variants)) continue;
    const compactedVariants = variants
      .slice(0, MAX_UNION_VARIANTS)
      .map((v) => compactNode(v, depth + 1))
      .filter((v): v is JsonObject => Boolean(v));
    if (compactedVariants.length > 0) out[key] = compactedVariants;
  }
  return out;
}

export function compactToolInputSchema(inputParameters: unknown): JsonObject {
  const c = compactNode(inputParameters, 0);
  if (!c) return { type: "object", properties: {} };
  if (!c.type) c.type = "object";
  if (c.type === "object" && !isRecord(c.properties)) c.properties = {};
  return c;
}
