import { streamText, tool, jsonSchema, type CoreMessage, type LanguageModelV1 } from "ai";
import type { RoutedTool } from "@mini-rube/tool-router";
import { executeTool, getInnerArray } from "@mini-rube/executor";
import { buildExpandTool, newExpansionState } from "./expand-tools";
import { buildInspectToolCatalogTool } from "./catalog-inspector";
import type { AgentEventHandler } from "./events";

export type TurnPlan = {
  kind: "bulk" | "direct" | "clarify";
  sinkMode?: "collect" | "persist";
  reasoning: string;
  steps: string[];
  clarifyQuestion?: string;
  skipIf?: Array<{ field: string; op: string; value?: unknown }>;
};

export type PlanningResult = {
  plan: TurnPlan | null;
  discoveredTools: RoutedTool[];
};

const MAX_PLAN_STEPS = 8;

const PLANNING_SYSTEM = `You are a planning assistant. Your only job: discover exact tool slugs, understand what they return, and submit a plan. Do NOT execute the user's task.

Procedure:
1. Call expand_tools for EACH capability needed (e.g. "list github issues for a repo", "create google spreadsheet", "append rows to google sheet", "get authenticated user profile / email").
   - For "make/create a Google Sheet from Drive files/resumes": expand at least source list, per-file download/read, create spreadsheet, and append rows.
2. For bulk source tools: call inspect_source with the chosen source slug and minimal args (e.g. owner+repo for GitHub) to fetch 2-3 sample items. Examine the item shapes — if the source mixes in unwanted item types (e.g. pull requests in an issues list), add the appropriate skipIf conditions.
3. Use inspect_tool_catalog if you need to browse by toolkit.
4. Call submit_plan with:
   - kind: "bulk" when the user wants ALL/EVERY items, or is exporting to a sheet/CSV, or needs a content-based filter; "direct" otherwise; "clarify" ONLY when defaults below can't fill in the missing details.
   - sinkMode: decide by DESTINATION, never by volume. "collect" when the user wants to SEE results in chat and named NO destination to write to — a large "show me / read / list / show the important ones" request is STILL collect (the runner automatically caps how many rows reach the model, so volume alone never overloads context for a collect task). "persist" when results are written to a destination the user named or implied (Google Sheet, spreadsheet, CSV, table, database). If the user asks to make/create/write/export/save a sheet/spreadsheet/CSV/table/database, sinkMode MUST be "persist". Volume by itself NEVER forces persist — only a destination does.
     CONTEXT-OVERLOAD RULE for PERSIST tasks (this is the #1 mistake — do not make it): When the task writes to a destination, you must CREATE THE DESTINATION FIRST and APPEND rows to it as they stream (sink.mode=append_rows). Doing the opposite — collecting everything into chat first and THEN creating the sheet — is WRONG: it forces every row through the model's limited context window and overflows it (the run dies with a context-length error). With append, each row goes straight to the destination and never sits in context. So for any "make/build a sheet/table from <many items>" task, the ONLY correct shape is: create destination -> list/read source -> extract -> append. NEVER collect-then-create. (This does NOT apply to collect tasks — a "show me" request stays collect regardless of size.)
   - reasoning: which slugs you found, what the sample revealed, why this approach fits
   - steps: 3-5 ordered actions with real slug names. For a persist task the FIRST step is creating the destination and the LAST step is appending rows to it — never a "collect" or "show in chat" step.
   - skipIf: any structural skip conditions you found from inspecting the sample (e.g. [{field:"pull_request",op:"exists"}] if PRs appeared)
   - clarifyQuestion: only if kind=clarify

Missing information is NOT a reason to clarify if it can be resolved by a tool or filled by a safe default. Before picking kind="clarify", run this test for EACH missing piece:

1. RESOLVABLE? Could a search/list/get tool fetch this value from the RESOURCE that holds it? An email lives on a CONTACT; an id lives on its parent object (sheet, file, channel, repo); "my"/"me"/"myself" lives on the AUTHENTICATED USER. If so: call expand_tools to find that lookup tool, make it an EARLY plan step, and do NOT clarify. This is the default for ANY identifier the user gave only by name or vague reference (e.g. "with Sam", "invite Karan", "to me", "the sales sheet").
2. DEFAULTABLE? Optional field, free-text copy the user didn't dictate (body, subject, title, event name), or anything the service defaults on its own? Omit it or use a minimal default (e.g. "See attached.", the attachment filename, the user's own short phrasing). A verb like "this"/"it"/"the file" with an attachment present means the attachment IS the payload — do not ask what to send. Do NOT clarify.
3. NEITHER? Only when a missing piece has no resolver tool AND no safe default — a genuine choice only the user can make — pick kind="clarify", and ask ONLY about that piece.

Also: if a required toolkit (the one whose slug the send/write step uses) is NOT in the connected toolkits list, the FIRST step must be a request_connection for that toolkit. The agent loop will handle the OAuth handoff.

For resume/document extraction, do not ask the user to clarify file format, document structure, or exact count just because files may be PDFs or vary by candidate. Plan source list -> native download/content read -> field extraction. A user note like "download is enough" is an instruction, not ambiguity.
Do not submit kind="clarify" when the user has provided: a folder/source, fields to extract, and a destination such as a Google Sheet. That is enough to execute.

Never invent slug names — only use slugs returned by expand_tools.`;

/**
 * Pre-execution planning round. Runs a lightweight streamText with only
 * expand_tools, inspect_tool_catalog, and submit_plan. Discovers real catalog
 * slugs and produces a structured plan before the main execution loop starts.
 * Best-effort: returns { plan: null, discoveredTools: [] } on any failure.
 */
export async function runPlanningRound(args: {
  message: string;
  messages: CoreMessage[];
  connectedToolkits: string[];
  userId: string;
  model: LanguageModelV1;
  emit: AgentEventHandler;
  attachments?: Array<{ id: string; filename: string; mimeType: string }>;
  /**
   * Read-shaped tools the router already surfaced this turn (including
   * prerequisite lookups). Seeds the planner's RESOLVABLE test so it doesn't
   * have to rediscover, e.g., a contacts-search tool from scratch — without
   * this the planner often clarifies instead of planning the lookup.
   */
  resolverTools?: RoutedTool[];
}): Promise<PlanningResult> {
  const expansion = newExpansionState();
  const planState: { plan: TurnPlan | null } = { plan: null };

  const tools = {
    expand_tools: buildExpandTool({
      connectedToolkits: args.connectedToolkits,
      // Empty set: let the planner discover ALL relevant slugs from scratch
      // so it sees the real canonical names even for already-routed tools.
      alreadyRouted: new Set<string>(),
      state: expansion,
      emit: args.emit,
      canExpand: true,
    }),
    inspect_tool_catalog: buildInspectToolCatalogTool({
      connectedToolkits: args.connectedToolkits,
      emit: args.emit,
    }),
    inspect_source: tool({
      description:
        "Fetch 2-3 sample items from a source tool to see what the real item shape looks like. " +
        "Use this after expand_tools to check whether the source mixes in unwanted item types. " +
        "Pass the same args you'd use in the bulk job (identifiers like owner+repo), but do NOT pass pagination params.",
      parameters: jsonSchema({
        type: "object",
        properties: {
          toolSlug: { type: "string" },
          args: { type: "object", additionalProperties: true },
        },
        required: ["toolSlug", "args"],
      }),
      execute: async (rawInput: unknown) => {
        const { toolSlug, args: toolArgs } = rawInput as { toolSlug: string; args: Record<string, unknown> };
        try {
          const result = await executeTool({
            toolSlug,
            userId: args.userId,
            args: { ...toolArgs, per_page: 3, page: 1 },
            options: { paginate: false },
          });
          if (!result.ok) return { error: result.error.message };
          const inner = getInnerArray(result.data);
          const items = Array.isArray(inner) ? inner.slice(0, 3) : [];
          if (items.length === 0) return { items: [], note: "Source returned no items — check args." };
          // Return a compact shape summary: top-level keys + value type/preview per item.
          const shapes = items.map((item) => {
            if (!item || typeof item !== "object") return item;
            const obj = item as Record<string, unknown>;
            return Object.fromEntries(
              Object.entries(obj).map(([k, v]) => [
                k,
                v === null ? "null"
                  : Array.isArray(v) ? `array(${(v as unknown[]).length})`
                  : typeof v === "object" ? `object(${Object.keys(v as object).slice(0, 4).join(",")})`
                  : typeof v === "string" ? v.slice(0, 60)
                  : v,
              ])
            );
          });
          return { sampleItems: shapes, count: items.length };
        } catch (err) {
          return { error: String((err as Error)?.message ?? err) };
        }
      },
    }),
    submit_plan: tool({
      description:
        "Submit the final plan after expand_tools (and optionally inspect_source) have confirmed slugs and item shapes. Call exactly once.",
      parameters: jsonSchema({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["bulk", "direct", "clarify"] },
          sinkMode: { type: "string", enum: ["collect", "persist"] },
          reasoning: { type: "string" },
          steps: { type: "array", items: { type: "string" } },
          clarifyQuestion: { type: "string" },
          skipIf: {
            type: "array",
            items: {
              type: "object",
              properties: {
                field: { type: "string" },
                op: { type: "string", enum: ["exists", "absent", "eq", "contains", "gte", "lte"] },
                value: {},
              },
              required: ["field", "op"],
            },
          },
        },
        required: ["kind", "reasoning", "steps"],
      }),
      execute: async (rawInput: unknown) => {
        const input = rawInput as {
          kind: string;
          sinkMode?: string;
          reasoning: string;
          steps: string[];
          clarifyQuestion?: string;
          skipIf?: Array<{ field: string; op: string; value?: unknown }>;
        };
        planState.plan = {
          kind: input.kind === "bulk" ? "bulk" : input.kind === "clarify" ? "clarify" : "direct",
          sinkMode: input.sinkMode === "collect" ? "collect" : input.sinkMode === "persist" ? "persist" : undefined,
          reasoning: input.reasoning,
          steps: Array.isArray(input.steps) ? input.steps : [],
          clarifyQuestion: typeof input.clarifyQuestion === "string" ? input.clarifyQuestion : undefined,
          skipIf: Array.isArray(input.skipIf) ? input.skipIf : undefined,
        };
        return { ok: true };
      },
    }),
  };

  const connectionsBlock = `Connected toolkits this user has authenticated: ${
    args.connectedToolkits.length > 0 ? args.connectedToolkits.join(", ") : "(none)"
  }
If the user's task requires a toolkit not in that list, the first plan step must be a request_connection for the missing toolkit.
`;

  const attachmentBlock =
    args.attachments && args.attachments.length > 0
      ? `Uploaded attachments available in this conversation (these are FIRST-CLASS inputs — they almost certainly override any contextual interpretation from earlier turns):
${args.attachments.map((a) => `- id=${a.id} filename="${a.filename}" mimeType=${a.mimeType}`).join("\n")}
When planning, treat the attached file(s) as the most likely referent of words like "this", "it", "the file", or "the attached". Your plan must show how the attachment will be used (e.g. as the body, the attachment param of a send tool, the source of an extract step). The agent will materialize the actual file reference at execution time via a { __attachmentId: <id> } placeholder.
`
      : "";
  const resolverBlock =
    args.resolverTools && args.resolverTools.length > 0
      ? `Lookup tools already available this turn (use these to satisfy the RESOLVABLE test — no need to rediscover them):
${args.resolverTools.map((t) => `- ${t.slug}: ${t.description.slice(0, 120)}`).join("\n")}
`
      : "";
  const system = `${connectionsBlock}\n${attachmentBlock}\n${resolverBlock}\n${PLANNING_SYSTEM}`;

  try {
    const result = streamText({
      model: args.model,
      system,
      messages: [
        ...args.messages.slice(0, -1),
        { role: "user" as const, content: args.message },
      ],
      tools,
      maxSteps: MAX_PLAN_STEPS,
      // Planning is a structural choice (kind / sinkMode / steps), not a
      // creative task. Default sampling (~1.0) lets sinkMode flip between
      // "collect" and "persist" turn-to-turn for the same prompt; pin low.
      temperature: 0.2,
    });
    // Drain the stream so tool calls execute; discard text output.
    for await (const _ of result.textStream) { /* planning text is internal */ }
  } catch {
    // Best-effort — main execution proceeds without the plan.
  }

  return { plan: planState.plan, discoveredTools: expansion.added };
}

export function buildPlanCue(plan: TurnPlan): string {
  if (plan.kind === "clarify") {
    return `(system: planner flagged ambiguous request — ask the user: "${plan.clarifyQuestion ?? "Can you be more specific?"}" before proceeding.)`;
  }
  const stepsText = plan.steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const bulkWarning =
    plan.kind === "bulk"
      ? ` IMPORTANT: use start_bulk_job — do NOT pull all items into context with direct calls. sink.mode=${plan.sinkMode === "collect" ? "collect" : "append_rows (user wants results persisted, not shown in chat)"}.`
      : "";
  const skipNote =
    plan.skipIf && plan.skipIf.length > 0
      ? `\nInspected source shape — use source.skipIf: ${JSON.stringify(plan.skipIf)}`
      : "";
  return `(system: pre-execution plan — kind=${plan.kind}. ${plan.reasoning}${bulkWarning}\nPlanned steps:\n${stepsText}${skipNote})`;
}
