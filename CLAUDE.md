# mini-rube v2 — contributor rules

A chat agent on top of Composio that dynamically picks tools per turn from the
full ~1300-tool catalog. The router is the product; everything else is
plumbing. Read `README.md` for the high-level shape.

## Repo layout

```
packages/
  composio/      SDK + auth registry + raw tool exec       (DAG: leaf)
  tool-router/   catalog index + hybrid scoring + routing  (deps: composio)
  executor/      smart wrapper: classify + retry + paginate (deps: composio)
  bulk-jobs/     declarative source→read→transform→sink     (deps: executor, tool-router)
  agent/         streamText loop + system prompt + AgentEvent emission
                 (deps: tool-router, executor, bulk-jobs)
apps/
  server/        Bun.serve; owns session state; SSE wraps AgentEvent
  web/           Vite + React; consumes SSE; imports @mini-rube/agent/events only
```

**The dependency graph is a strict DAG. Never break it.** No upward imports
(executor must not import agent), no app-to-app imports (web must not
import server), no package-to-app imports (no package imports `apps/*`).

## Hard rules

1. **Packages are inert at import time.** No env reads at module load, no
   side-effecting top-level `await`, no module-level `register("foo")` calls.
   All configuration is explicit from the app (`apps/server/src/bootstrap.ts`).
   The composio package's earlier eager `register()` calls were a bug; do
   not reintroduce them.

2. **Apps don't import apps.** If `apps/web` needs a type that lives in
   `apps/server`, that type belongs in a package. The current example:
   `AgentEvent` lives in `@mini-rube/agent/events` (subpath export, zero
   runtime deps) and both apps import it.

3. **No toolkit slugs in library code.** The strings "googlesuper" and
   "github" appear ONLY in `apps/server/src/bootstrap.ts`. Adding Slack
   tomorrow = one new `registerToolkit("slack", env.SLACK_AUTH_CONFIG_ID)`
   line. If you find yourself writing `if (slug.startsWith("GITHUB_"))` in
   a package, push it to an adapter (see `packages/executor/src/paginators/`
   for the pattern).

4. **State lives in apps, not packages.** Packages return data or accept
   callbacks. Server's `state.ts:applyEvent` is the only place server-side
   state is mutated; web's `chat-store.ts` reducer is the only place
   client-side state is mutated. If you need to "remember something" in a
   package, take a callback parameter.

5. **AgentEvent is the wire format.** The server serializes it as SSE;
   the web parses it back. Same TypeScript type, both sides. **Adding a
   new event type requires updates in three places**: `agent/src/events.ts`
   (the type), `apps/server/src/state.ts:applyEvent` (server projection),
   `apps/web/src/state/chat-store.ts:applyEvent` (UI projection). Both
   reducers have a `default` arm so adding events is non-breaking, but the
   feature is only complete when both projections handle it.

6. **UI never types display copy via the agent.** The agent emits
   semantic enums (`reason: "shadowed-by-bulk"`); `apps/web/src/labels.ts`
   maps them to user-facing strings. Localising or rewording = one-line
   change there; never edit prompts to change copy.

7. **No `any` in new code.** `strict` + `noUncheckedIndexedAccess` are on.
   The one waiver (`Record<string, any>` in `agent/src/tool-bridge.ts`) is
   documented and bounded — AI SDK overloads need it.

8. **Comments explain WHY, not WHAT.** A line saying "increments counter"
   gets deleted. A line saying "Idempotency-aware: never retry a write
   after the upstream may have accepted it" stays forever. Past-incident
   comments belong in commit messages, not source.

9. **Don't add error handling for impossible cases.** Trust internal code
   and framework guarantees. Validate at system boundaries only: HTTP
   requests, LLM JSON responses, file I/O.

10. **One way to do each thing.** One `executeTool`, one `routeTools`,
    one `startJob`, one `runAgentTurn`. If you find a near-twin, merge or
    delete; don't add a third.

## Adding a new toolkit (the contract)

This is the single test of whether v2 has stayed clean. The full recipe:

1. `apps/server/src/bootstrap.ts`: add one line:
   `registerToolkit("slack", process.env.SLACK_AUTH_CONFIG_ID!)`.
2. Set the env var.
3. Delete `data/tool-index.json` (or `POST /api/tools/reindex`).
4. Restart.

If your change touches anything outside step 1, you broke a rule. Common
violations: editing the router for a slug regex, editing bulk-jobs for a
new sink, editing agent prompts to mention the new toolkit. Each has a
generic mechanism — use it.

The one place toolkit-specific code is allowed: `packages/executor/src/paginators/`.
A new toolkit with a non-standard pagination shape gets one new adapter
file (e.g. `paginators/slack.ts`), registered in `paginators/index.ts`.
Zero changes elsewhere.

## Commands

```bash
# Dev
bun --hot apps/server/src/index.ts        # backend  on :3001
(cd apps/web && bunx vite)                # frontend on :5173

# Type-check everything
for p in composio tool-router executor bulk-jobs agent; do
  bunx tsc -p packages/$p/tsconfig.json --noEmit
done
bunx tsc -p apps/server/tsconfig.json --noEmit
bunx tsc -p apps/web/tsconfig.json
```

## Common pitfalls

- **Module-level mutable state.** Almost always wrong in a package; almost
  always fine in `apps/*`. If a package needs to "remember" something
  across calls, it's usually a missing constructor argument or a
  callback.

- **Putting agent prompt text in the runtime.** New rules go into
  `packages/agent/src/prompts/rules.ts` as `Rule` entries. The template
  is rendered from the array; the array is the canonical source.

- **Sinking events into `console.log` instead of `AgentEvent`.** If the
  UI should know something happened, emit an event. Logs are for
  developer debugging only.

- **Hardcoding `"Sheet1"` as a Google Sheets tab name.** Google localizes
  it ("Feuille 1" on French accounts); `packages/bulk-jobs/src/sinks/google-sheets.ts`
  reads the localized title from the create response. If you copy the
  pattern for another spreadsheet sink, do the same.

- **Reading `process.env` directly in a route.** Add to
  `apps/server/src/bootstrap.ts`'s validation step and pass through
  config. Late-discovered missing env vars are the worst kind of bug.

## When in doubt

- Tighter file > looser file.
- Smaller function > larger function.
- Fewer abstractions > more abstractions.
- Pure function > impure function.
- Inline > clever indirection.
- Delete dead code on sight; `git` remembers.

## Agent skills

### Issue tracker

Issues and PRDs live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
