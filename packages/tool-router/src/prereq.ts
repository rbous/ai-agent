import { callJsonLLM } from "./llm";
import { buildBm25Index } from "./bm25";
import { searchTokens } from "./tokenize";
import { searchByCapability, slugSuffix, buildConnectedSuffixIndex } from "./search";
import type { IndexedTool, RoutedTool } from "./types";

const READ_VERB_RE =
  /^[A-Z]+_(?:GET|LIST|SEARCH|FIND|FETCH|READ|BROWSE|INSPECT|COUNT|RESOLVE|LOOKUP|DESCRIBE|SHOW|VIEW)(?:_|$)/;

// If a token appears in fewer than this many tool slugs, we treat it as a
// user-supplied value (proper noun, project name) rather than catalog vocab.
const CATALOG_VOCAB_MIN_DOCS = 3;

const MAX_PREREQ_CAPABILITIES = 3;
const TOP_K_PER_PREREQ = 5;
const MAX_PREREQ_TOOLS = 6;

const PREREQ_SYSTEM = `You emit GENERIC TOOL-CATALOG QUERIES so a downstream embedding search can locate prerequisite tools in a catalog of ~1300 connected tools.

Each query you emit is matched against TOOL DESCRIPTIONS. Tools are catalogued by what RESOURCE they operate on (contacts, files, calendar events, channels, repositories, users…), not by the field-value the caller wants to extract. So your query MUST name the RESOURCE the tool returns, not the value the caller will read off it.

Procedure for each input field whose value the user did NOT supply:
  1. Identify the RESOURCE that holds the value. Examples: "an attendee email" lives on a "contact"; "a spreadsheet ID" lives on a "google sheet"; "a channel ID" lives on a "slack channel"; "the auth user's username" lives on "the authenticated user".
  2. Emit a query of shape "<read verb> <resource> [by <selector>]". The verb is a generic lookup word (search/list/find/get). The selector says how to filter (by name, by date, for the authenticated user).
  3. The query must contain the WORD FOR THE RESOURCE (e.g. "contact", "sheet", "channel", "repository"). Without that word, embedding search cannot find the right tool.

HARD RULES (each query MUST satisfy all of these):
- The query CONTAINS the resource word (contact/file/sheet/event/channel/repo/user/etc.).
- The query does NOT contain proper nouns from the user message (no "Nabil", "Karan", "acme-corp").
- The query does NOT contain possessives ("X's email", "Bob's address").
- The query does NOT center on the field name ("get email address for…", "the spreadsheet ID", "find an email") — the field name alone tells embedding nothing about which TOOL fetches it.
- Treat OPTIONAL input fields as needed when the user's message implies them ("with X" implies attendees; "send to X" implies a recipient; "share with X" implies a permission target).
- 0-3 queries. Output JSON: { "prerequisites": string[] }.

EXAMPLES (tool-catalog style):
- User: "set up a sync next Tuesday with Sam"
  Resource that holds Sam's email: a CONTACT.
  ✓ "search google contacts by name"
  ✗ "get email address for"          (no resource word, names the value)
  ✗ "get Sam's email address"        (proper noun + names the value)
- User: "list my repos"
  Resource: the AUTHENTICATED USER.
  ✓ "get authenticated github user"
  ✗ "find my username"               (names the value, not the resource)
- User: "append rows to my sales sheet"
  Resource: a google SHEET.
  ✓ "list user google sheets"
  ✗ "the spreadsheet ID"             (names the value)`;

/**
 * Strip tokens that are almost certainly user-supplied values rather than
 * catalog vocabulary: tokens that appear in the user's message AND have very
 * low document-frequency in the catalog. Also strips possessives
 * ("nabil's" -> "") regardless of context.
 */
function sanitizePrereqQuery(
  query: string,
  userMessage: string,
  catalog: IndexedTool[]
): string {
  const index = buildBm25Index(catalog);
  const messageTokens = new Set(searchTokens(userMessage));

  const withoutPossessives = query.replace(/\b[\p{L}][\p{L}\d-]*['’]s\b/gu, "");
  const words = withoutPossessives.split(/\s+/);
  const kept: string[] = [];
  for (const word of words) {
    const normalized = searchTokens(word)[0];
    if (!normalized) { kept.push(word); continue; }
    const inMessage = messageTokens.has(normalized);
    const df = index.documentFrequency.get(normalized) ?? 0;
    if (inMessage && df < CATALOG_VOCAB_MIN_DOCS) continue;
    kept.push(word);
  }
  return kept.join(" ").replace(/\s+/g, " ").trim();
}

function summarizeSelected(connected: RoutedTool[]) {
  return connected.map((t) => {
    const params = t.inputParameters as {
      properties?: Record<string, unknown>;
      required?: string[];
    } | null;
    const requiredSet = new Set(params?.required ?? []);
    const fields: Array<{ name: string; description?: string; required: boolean }> = [];
    if (params?.properties) {
      for (const [name, propSchema] of Object.entries(params.properties).slice(0, 20)) {
        const desc =
          propSchema && typeof propSchema === "object" && "description" in propSchema
            ? String((propSchema as { description?: unknown }).description ?? "")
            : "";
        fields.push({
          name,
          description: desc ? desc.slice(0, 120) : undefined,
          required: requiredSet.has(name),
        });
      }
    }
    return { slug: t.slug, description: t.description.slice(0, 200), fields };
  });
}

export type PrereqExpansion = {
  added: RoutedTool[];
  capabilities: Array<{ capability: string; matchedSlugs: string[] }>;
};

export async function expandPrerequisites(args: {
  message: string;
  catalog: IndexedTool[];
  connected: RoutedTool[];
  connectedToolkits: string[];
  searchMode: "embedding" | "lexical";
}): Promise<PrereqExpansion> {
  const { message, catalog, connected, connectedToolkits, searchMode } = args;
  const empty: PrereqExpansion = { added: [], capabilities: [] };

  let result: unknown;
  try {
    result = await callJsonLLM(
      PREREQ_SYSTEM,
      `User request: ${message}\n\nSelected tools:\n${JSON.stringify(summarizeSelected(connected), null, 2)}`,
      '{ "prerequisites": string[] }'
    );
  } catch {
    return empty;
  }

  const parsed = result as { prerequisites?: unknown };
  if (!parsed || !Array.isArray(parsed.prerequisites)) return empty;

  const rawCaps = (parsed.prerequisites as unknown[])
    .filter((c): c is string => typeof c === "string")
    .slice(0, MAX_PREREQ_CAPABILITIES);

  const caps = rawCaps
    .map((c) => sanitizePrereqQuery(c, message, catalog))
    .filter((c) => c.length > 0);

  const alreadySelected = new Set(connected.map((t) => t.slug));
  const added: RoutedTool[] = [];
  const capabilities: Array<{ capability: string; matchedSlugs: string[] }> = [];
  let addedCount = 0;

  // Same fallback the main router uses: a lookup surfaced from an unconnected
  // toolkit (GMAIL_SEARCH_PEOPLE) maps to its connected equivalent
  // (GOOGLESUPER_SEARCH_PEOPLE) by slug suffix. Without this, embedding rank
  // alone decides which toolkit's contact tool wins, so the prereq is dropped
  // whenever the top hit happens to belong to an unconnected toolkit.
  const connectedBySuffix = buildConnectedSuffixIndex(catalog, connectedToolkits);

  for (const cap of caps) {
    const hits = await searchByCapability(cap, catalog, TOP_K_PER_PREREQ, searchMode);
    const matchedSlugs: string[] = [];
    for (const hit of hits) {
      if (addedCount >= MAX_PREREQ_TOOLS) break;
      const tool = connectedToolkits.includes(hit.tool.toolkit)
        ? hit.tool
        : connectedBySuffix.get(slugSuffix(hit.tool.slug));
      if (!tool) continue;
      if (alreadySelected.has(tool.slug)) continue;
      // Prereqs are lookups by definition. Restricting to read-shaped verbs
      // is stricter and more general than blacklisting mutation verbs —
      // DELETE / ADD / UPDATE all sneak in via embedding noise otherwise.
      if (!READ_VERB_RE.test(tool.slug)) continue;

      added.push({
        slug: tool.slug,
        toolkit: tool.toolkit,
        description: tool.description,
        inputParameters: tool.inputParameters,
        score: hit.score,
        source: "prereq",
      });
      alreadySelected.add(tool.slug);
      matchedSlugs.push(tool.slug);
      addedCount++;
    }
    if (matchedSlugs.length > 0) capabilities.push({ capability: cap, matchedSlugs });
  }

  return { added, capabilities };
}
