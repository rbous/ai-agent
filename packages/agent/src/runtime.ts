import { streamText, type CoreMessage, type LanguageModelV1 } from "ai";
import { routeTools, type RoutedTool, catalogSafetyLookup } from "@mini-rube/tool-router";
import type { SafetyLookup } from "@mini-rube/executor";
import type { AgentEvent, AgentEventHandler } from "./events";
import { buildSystemPrompt, type Attachment } from "./prompts/system";
import { buildRoutedTools } from "./tool-bridge";
import { buildExpandTool, newExpansionState } from "./expand-tools";
import { buildInspectToolCatalogTool } from "./catalog-inspector";
import { buildRequestConnectionTool } from "./request-connection";
import { buildDiscoverToolkitTool } from "./discover-toolkit";
import { buildStartBulkJobTool } from "./bulk-bridge";
import { lastUserMessageText, recentContextString } from "./message-utils";
import { detectUserRequestedCount } from "./input-heuristics";
import { runPlanningRound, buildPlanCue } from "./planner";

// Read-shaped slugs: the lookups that can resolve an identifier (contact
// search, profile get, file list). Mirrors the router's prereq classifier.
const READ_VERB_RE =
  /^[A-Z]+_(?:GET|LIST|SEARCH|FIND|FETCH|READ|BROWSE|INSPECT|COUNT|RESOLVE|LOOKUP|DESCRIBE|SHOW|VIEW)(?:_|$)/;

const MAX_EXPAND_ROUNDS = 4;
const MAX_STEPS_PER_ROUND = 8;
const AUTO_EXPAND_ADD_LIMIT = 5;
// End-to-end turns can legitimately run for minutes (bulk progress + final
// summarization). Keep this above normal long-turn durations so we don't
// abort successful runs mid-finish.
const TURN_TIMEOUT_MS = 240_000;
// After a collect job returns rows, the agent still needs to create a sheet and
// append — give it a fresh window rather than the leftover time from a long collect.
const POST_COLLECT_TIMEOUT_MS = 240_000;
const RESPONSE_PULL_TIMEOUT_MS = 3_000;

/**
 * Lazy upload bridge. The agent calls this when it sees an `{__attachmentId}`
 * placeholder in tool args. The caller (server) does the Composio upload for
 * the specific tool + toolkit and returns the file reference the executor
 * will pass through.
 */
export type AttachmentResolver = (
  attachmentId: string,
  toolSlug: string,
  toolkitSlug: string
) => Promise<{ name: string; mimetype: string; s3key: string }>;

export type RunAgentTurnInput = {
  userId: string;
  messages: CoreMessage[];
  connectedToolkits: string[];
  attachments?: Attachment[];
  /** Caller's language model — wire your provider + model id here. */
  model: LanguageModelV1;
  onEvent: AgentEventHandler;
  safetyLookup?: SafetyLookup;
  onJobStarted?: (handle: import("@mini-rube/bulk-jobs").JobHandle) => void;
  globalMaxItems?: number;
  hasActiveJob?: () => boolean;
  resolveAttachment?: AttachmentResolver;
};

/**
 * Run a single agent turn. Emits AgentEvents through onEvent for routing,
 * tool lifecycle, expand_tools, bulk-job progress, and text deltas.
 * Resolves when the turn is fully complete (text generation finished AND
 * no further expansion rounds queued).
 *
 * No abort gymnastics: expand_tools sets a flag, the current streamText
 * finishes naturally, and we run another round if the flag is set.
 */
export async function runAgentTurn(input: RunAgentTurnInput): Promise<void> {
  const { userId, messages, connectedToolkits, model, onEvent } = input;
  const safetyLookup: SafetyLookup = input.safetyLookup ?? catalogSafetyLookup;
  const attachments = input.attachments ?? [];

  const userText = lastUserMessageText(messages);
  const recent = recentContextString(messages);
  const writeExpected = likelyNeedsWriteCompletion(userText);
  // Regex over the raw prompt is a weak first guess; the planner's kind="bulk"
  // verdict (set below) is authoritative and ORs in. Without that, a bulk task
  // phrased without "all/every/<N>" leaves direct reads unguarded — they pull
  // the whole collection in one call and 413 instead of routing through a job.
  let enforceBulkFirst = shouldEnforceBulkFirst(userText);

  emit(onEvent, { type: "activity", label: "Routing tools…" });
  const route = await routeTools({
    message: userText,
    connectedToolkits,
    recentContext: recent || undefined,
  });
  emit(onEvent, {
    type: "routing-trace",
    selected: route.selected.map((t) => ({
      slug: t.slug,
      toolkit: t.toolkit,
      score: t.score,
      source: t.source,
    })),
    missingConnections: route.missingConnections,
    capabilities: route.capabilities,
  });
  emit(onEvent, {
    type: "attempt-log",
    phase: "plan",
    message: `Routed ${route.selected.length} tools for this turn.`,
    data: {
      capabilities: route.capabilities,
      topTools: route.selected.slice(0, 8).map((t) => t.slug),
      missingConnections: route.missingConnections.map((m) => m.toolkit),
    },
  });
  if (route.selected.length === 0 && route.missingConnections.length > 0) {
    const seen = new Set<string>();
    for (const miss of route.missingConnections) {
      const toolkit = miss.toolkit.trim().toLowerCase();
      if (!toolkit || seen.has(toolkit)) continue;
      seen.add(toolkit);
      emit(onEvent, {
        type: "request-connection",
        toolkit,
        reason: `Required to use ${miss.topToolSlug} for this request.`,
      });
    }
    emit(onEvent, {
      type: "attempt-log",
      phase: "result",
      message: "No callable tools available; emitted connection requests and paused turn.",
      data: { missing: route.missingConnections },
    });
    emit(onEvent, { type: "activity", label: null });
    emit(onEvent, { type: "done", rounds: 1 });
    return;
  }
  // Mutable across rounds: discover_toolkit may extend this set mid-turn so
  // request_connection can immediately accept a newly-discovered slug.
  const requestableToolkits = new Set<string>([
    ...connectedToolkits,
    ...route.selected.map((t) => t.toolkit),
    ...route.missingConnections.map((m) => m.toolkit),
  ]);

  // Shared, mutated across rounds as expand_tools adds slugs.
  const routedSlugs = new Set<string>(route.selected.map((t) => t.slug));
  const routedTools: RoutedTool[] = [...route.selected];

  // Turn-scoped: identical tool calls across rounds are suppressed as duplicates.
  const seenSignatures = new Set<string>();

  // Pre-execution planning round: a mini streamText with expand_tools +
  // submit_plan so the planner discovers real catalog slugs before the main
  // loop starts. Discovered tools are merged into routedSlugs immediately.
  // Best-effort — if it fails, execution proceeds with the initial route.
  emit(onEvent, { type: "activity", label: "Planning…" });
  const planResult = await runPlanningRound({
    message: userText,
    messages,
    connectedToolkits,
    userId,
    model,
    emit: onEvent,
    attachments: attachments.length > 0 ? attachments.map((a) => ({
      id: a.id,
      filename: a.filename,
      mimeType: a.mimeType,
    })) : undefined,
    // Seed the planner's RESOLVABLE test with the read-shaped tools the router
    // already surfaced (prereq lookups like a contacts search). Without this
    // the planner tends to clarify instead of planning the lookup it needs.
    resolverTools: route.selected.filter((t) => READ_VERB_RE.test(t.slug)),
  }).catch(() => ({ plan: null, discoveredTools: [] as RoutedTool[] }));

  for (const t of planResult.discoveredTools) {
    if (!routedSlugs.has(t.slug)) {
      routedSlugs.add(t.slug);
      routedTools.push(t);
    }
  }

  // Only persist-intent bulk jobs (write rows to a sheet/table) have the
  // "create the destination then stop" failure mode. Collect-mode jobs return
  // rows to chat and must NOT trip the populate-the-destination guard below.
  const planWantsPersist = planResult.plan?.sinkMode === "persist";
  let currentMessages: CoreMessage[] = [...messages];
  if (planResult.plan) {
    if (planResult.plan.kind === "bulk") enforceBulkFirst = true;
    console.log(
      `[planner] kind=${planResult.plan.kind} sinkMode=${planResult.plan.sinkMode ?? "(undefined)"} steps=${planResult.plan.steps?.length ?? 0} enforceBulkFirst=${enforceBulkFirst}`
    );
    emit(onEvent, {
      type: "attempt-log",
      phase: "plan",
      message: `Pre-execution plan: kind=${planResult.plan.kind}. ${planResult.plan.reasoning}`,
      data: {
        kind: planResult.plan.kind,
        steps: planResult.plan.steps,
        discoveredSlugs: planResult.discoveredTools.map((t) => t.slug),
      },
    });
    currentMessages = [
      ...messages.slice(0, -1),
      {
        role: "user" as const,
        content: `${buildPlanCue(planResult.plan)}\n\n${userText}`,
      },
    ];
  }
  let round = 0;
  let sawWriteCall = false;
  let sawWriteSuccess = false;
  let previousRoundAddedCount = 0;
  let forcedSummaryRetryUsed = false;
  let aborted = false;
  // A bulk-intent turn isn't done until a job actually starts. Creating the
  // destination (e.g. a sheet) is a write, so it satisfies sawWriteSuccess
  // below even though no rows were written — this tracks the real signal.
  let bulkJobStarted = false;

  while (round <= MAX_EXPAND_ROUNDS) {
    const expansion = newExpansionState();
    const canExpand = round < MAX_EXPAND_ROUNDS;
    let roundToolCalls = 0;
    let roundRequestedConnection = false;
    let abortActiveRound: AbortController | null = null;
    const roundCalledSlugs = new Set<string>();
    const roundStartedById = new Map<string, string>();
    const roundResultSlugs = new Set<string>();
    const emitRound: AgentEventHandler = (event) => {
      if (event.type === "tool-call-start") {
        roundToolCalls++;
        roundCalledSlugs.add(event.slug);
        roundStartedById.set(event.id, event.slug);
      }
      if (event.type === "tool-call-result") {
        const slug = roundStartedById.get(event.id);
        if (slug) roundResultSlugs.add(slug);
      }
      if (event.type === "request-connection") {
        roundRequestedConnection = true;
        abortActiveRound?.abort();
      }
      if (event.type === "bulk-job-started") {
        bulkJobStarted = true;
      }
      emit(onEvent, event);
    };

    const system = buildSystemPrompt({
      connectedToolkits,
      missingConnections: route.missingConnections,
      routedSlugs: routedTools.map((t) => t.slug),
      attachments,
    });

    emit(onEvent, {
      type: "activity",
      label:
        round === 0
          ? "Composing reply…"
          : previousRoundAddedCount > 0
            ? `Continuing with ${previousRoundAddedCount} new tools…`
            : "Retrying execution…",
    });
    emit(onEvent, {
      type: "attempt-log",
      phase: "attempt",
      message: `Round ${round + 1} started with ${routedTools.length} available routed tools.`,
      data: { round: round + 1, routedTools: routedTools.slice(0, 12).map((t) => t.slug) },
    });

    // Hard ceiling on a single streamText invocation. Stored in a ref so the
    // collect-complete callback can reset it — a long collect eats most of the
    // budget and the agent still needs time to create+write the destination.
    const turnAbort = new AbortController();
    abortActiveRound = turnAbort;
    const timerRef = { current: setTimeout(() => turnAbort.abort(), TURN_TIMEOUT_MS) };
    const resetTimerAfterCollect = () => {
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => turnAbort.abort(), POST_COLLECT_TIMEOUT_MS);
    };

    const tools = {
      ...buildRoutedTools({
        routed: routedTools,
        userId,
        emit: emitRound,
        safetyLookup,
        enforceBulkFirst,
        seenSignatures,
        resolveAttachment: input.resolveAttachment,
      }),
      inspect_tool_catalog: buildInspectToolCatalogTool({ connectedToolkits, emit: emitRound }),
      expand_tools: buildExpandTool({
        connectedToolkits,
        alreadyRouted: routedSlugs,
        state: expansion,
        emit: emitRound,
        canExpand,
      }),
      request_connection: buildRequestConnectionTool({
        connectedToolkits,
        allowedToolkits: requestableToolkits,
        emit: emitRound,
      }),
      discover_toolkit: buildDiscoverToolkitTool({
        requestableToolkits,
        emit: emitRound,
      }),
      start_bulk_job: buildStartBulkJobTool({
        userId,
        userText,
        emit: emitRound,
        safetyLookup,
        routedSlugs: routedTools.map((t) => t.slug),
        onJobStarted: input.onJobStarted,
        globalMaxItems: input.globalMaxItems,
        onCollectComplete: resetTimerAfterCollect,
        hasActiveJob: input.hasActiveJob,
        requirePersist: planWantsPersist,
      }),
    };

    console.log(`[agent] round=${round} starting streamText: msgs=${currentMessages.length} tools=${Object.keys(tools).length} systemBytes=${system.length}`);

    const result = streamText({
      model,
      system,
      messages: currentMessages,
      tools,
      maxSteps: MAX_STEPS_PER_ROUND,
      abortSignal: turnAbort.signal,
    });

    try {
      let deltaCount = 0;
      let emittedText = "";
      for await (const delta of result.textStream) {
        if (delta) {
          deltaCount++;
          emittedText += delta;
          emit(onEvent, { type: "text-delta", delta });
        }
      }
      const reason = await result.finishReason;
      console.log(`[agent] round=${round} streamText done: deltas=${deltaCount} finishReason=${reason}`);
      if (roundCalledSlugs.size > 0 && !sawWriteCall) {
        sawWriteCall = await hasWriteLikeCall(roundCalledSlugs, safetyLookup);
      }
      if (roundResultSlugs.size > 0 && !sawWriteSuccess) {
        sawWriteSuccess = await hasWriteLikeCall(roundResultSlugs, safetyLookup);
      }

      // Keep one output-based retry guard: don't end the turn with a
      // completion claim for write-intent tasks unless we saw a successful
      // write-shaped tool result.
      if (
        !expansion.requested &&
        canExpand &&
        writeExpected &&
        roundToolCalls > 0 &&
        !roundRequestedConnection &&
        looksLikeCompletionClaim(emittedText) &&
        !sawWriteSuccess
      ) {
        expansion.requested = true;
        emit(onEvent, {
          type: "attempt-log",
          phase: "retry",
          message: "Completion text detected without confirmed write result; forcing another execution round.",
          data: { round: round + 1, finishReason: reason },
        });
      }
      // A bulk-intent turn (planner said kind=bulk) must actually run a bulk
      // job. The agent sometimes creates the destination and stops — which
      // trips sawWriteSuccess above (a CREATE is a write) yet no rows were
      // ever written. Force another round until a job has actually started.
      if (
        !expansion.requested &&
        canExpand &&
        planWantsPersist &&
        !bulkJobStarted &&
        roundToolCalls > 0 &&
        !roundRequestedConnection
      ) {
        expansion.requested = true;
        emit(onEvent, {
          type: "attempt-log",
          phase: "retry",
          message: "Persist-intent turn did tool work but no bulk job started; forcing another round to populate the destination.",
          data: { round: round + 1, finishReason: reason },
        });
      }
      // Some providers may finish after tool execution without emitting any
      // assistant text. Force one extra round so the user gets a concrete
      // summary instead of an abrupt stop after tool calls.
      if (
        !expansion.requested &&
        !forcedSummaryRetryUsed &&
        deltaCount === 0 &&
        (roundToolCalls > 0 || roundResultSlugs.size > 0)
      ) {
        expansion.requested = true;
        forcedSummaryRetryUsed = true;
        emit(onEvent, {
          type: "attempt-log",
          phase: "retry",
          message: "No assistant text was emitted after tool activity; forcing a summary round.",
          data: { round: round + 1, toolCallsStarted: roundToolCalls, resultSlugs: [...roundResultSlugs] },
        });
      }
      emit(onEvent, {
        type: "attempt-log",
        phase: "result",
        message: `Round ${round + 1} finished.`,
        data: {
          finishReason: reason,
          textDeltas: deltaCount,
          toolCallsStarted: roundToolCalls,
          requestedConnection: roundRequestedConnection,
          calledSlugs: [...roundCalledSlugs],
          successfulResultSlugs: [...roundResultSlugs],
          expandRequested: expansion.requested,
        },
      });
    } catch (err) {
      if (roundRequestedConnection) {
        emit(onEvent, {
          type: "attempt-log",
          phase: "result",
          message: "Connection request emitted; stopped generation immediately and paused turn.",
          data: { round: round + 1, requestedConnection: true, aborted: true },
        });
      } else if (isAbortError(err) || turnAbort.signal.aborted) {
        aborted = true;
        emit(onEvent, {
          type: "attempt-log",
          phase: "result",
          message: "Round aborted during teardown/timeout; ending turn without crashing.",
          data: { round: round + 1, aborted: true, reason: String((err as Error)?.message ?? err) },
        });
      } else {
        throw err;
      }
    } finally {
      clearTimeout(timerRef.current);
      abortActiveRound = null;
    }

    if (aborted) break;

    if (roundRequestedConnection) {
      break;
    }

    if (!expansion.requested) break;

    // Merge new tools (expand-tools already pushed them onto state.added).
    for (const t of expansion.added) {
      if (!routedSlugs.has(t.slug)) {
        routedSlugs.add(t.slug);
        routedTools.push(t);
      }
    }

    // Carry the assistant + tool messages forward so the next round has
    // full context (the model sees its own prior tool calls and results).
    try {
      const resp = await promiseWithTimeout(result.response, RESPONSE_PULL_TIMEOUT_MS);
      currentMessages = [...currentMessages, ...(resp.messages as CoreMessage[])];
    } catch {
      // If response can't be pulled, continue without it.
    }

    // Synthetic continuation cue so the next round picks up the task.
    const continuationCue =
      expansion.added.length > 0
        ? `(system: tools were just expanded. Newly available: ${expansion.added
            .map((t) => t.slug)
            .join(", ")}. Continue executing my original request now using these tools — do not say you are loading or waiting; the tools are live.)`
        : planWantsPersist && !bulkJobStarted
          ? "(system: this is a bulk task and you have NOT populated the destination yet. Creating the sheet/table is not enough — you MUST call start_bulk_job now to read the items and write the rows. Do not claim the task is done until the job has started.)"
          : "(system: continue executing the original request now. Do not narrate intended actions like 'I'll call' or 'let me'. Call the required tool immediately, then report the real tool result.)";

    currentMessages.push({
      role: "user",
      content: continuationCue,
    });
    emit(onEvent, {
      type: "attempt-log",
      phase: "retry",
      message:
        expansion.added.length > 0
          ? `Expanded tools and retrying with ${expansion.added.length} newly added tools.`
          : "Retrying same request without new tools to force concrete execution.",
      data: { addedSlugs: expansion.added.map((t) => t.slug), round: round + 1 },
    });

    previousRoundAddedCount = expansion.added.length;
    round++;
  }

  emit(onEvent, { type: "activity", label: null });
  emit(onEvent, { type: "done", rounds: round + 1 });
}

function shouldEnforceBulkFirst(userText: string): boolean {
  const requested = detectUserRequestedCount(userText);
  if (requested && requested > 10) return true;
  return /\b(all|every|each)\b/i.test(userText);
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number };
  return e.name === "AbortError" || e.code === 20;
}

function emit(handler: AgentEventHandler, event: AgentEvent): void {
  try { handler(event); } catch (err) {
    console.error("[agent] onEvent handler threw:", err);
  }
}

function likelyNeedsWriteCompletion(text: string): boolean {
  const t = text.toLowerCase();
  const asksToCreateOrSend =
    t.includes("create") || t.includes("make") || t.includes("write") || t.includes("send") || t.includes("post");
  const asksForDataMovement =
    t.includes("with ") || t.includes("from ") || t.includes("into ") || t.includes("to ") || t.includes("and ");
  return asksToCreateOrSend && asksForDataMovement;
}

function looksLikeCompletionClaim(text: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes("done") ||
    t.includes("completed") ||
    t.includes("created") ||
    t.includes("added") ||
    t.includes("written") ||
    t.includes("sent")
  );
}


async function hasWriteLikeCall(slugs: Set<string>, safetyLookup: SafetyLookup): Promise<boolean> {
  for (const slug of slugs) {
    try {
      const safety = await safetyLookup(slug);
      if (safety === "write" || safety === "destructive") return true;
    } catch {
      // best-effort: if classifier fails, keep checking others
    }
  }
  return false;
}

async function promiseWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<T>([
      promise,
      new Promise<T>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
