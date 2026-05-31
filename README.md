# mini-rube

a chat agent on top of composio that picks the right tools per turn from the
full ~1300-tool catalog. you connect your accounts (gmail, github, etc.) and
ask it to do things.

## run it

```
bun install
cp .env.example .env   # then fill in your keys
bun run dev
```

then open http://localhost:5173, click "connect" on the toolkits you want, and
chat.

env vars:

- `COMPOSIO_API_KEY` — required. get one at https://platform.composio.dev.
- `OPENROUTER_API_KEY` — required. agent + worker + router all go through openrouter.
- `CHAT_MODEL` — optional, defaults to `anthropic/claude-haiku-4-5`.
- `BULK_MAX_ITEMS` — optional, defaults to 10000. caps any single bulk job.

auth configs are pulled from composio at runtime. add a toolkit by creating
its auth config in composio's dashboard and restarting — no code changes.

## what's in the box

```
packages/
  composio/         sdk init, auth registry, raw tool exec
  tool-router/      catalog index + hybrid scoring (cosine + bm25 + arg-fit) + llm rerank
  executor/         classified errors, retry, pagination adapters
  bulk-jobs/        declarative source → read → transform → sink runner
  agent/            streamtext loop, system prompt, expand_tools, agentevent
apps/
  server/           bun.serve, session state, sse stream
  web/              vite + react chat ui
```

strict dag, no upward imports.

## how the prompts work

the five required prompts all route through the same primitives:

- **read my last 100 emails, show the important ones** — bulk job. source =
  gmail list (ids only). per-item read = fetch message. transform = llm filter
  with `filterPrompt: "important"`. sink = collect. no per-email tool calls in
  chat context.
- **schedule with karan** — router chains contacts search → create event. no
  full email needed; the agent uses the search result.
- **all 550 issues into a sheet** — bulk job. github source paginates via the
  github adapter. transform extracts {title, problem}. sink = append_rows to a
  new google sheet, batched at 10 rows so progress is visible.
- **1k resumes from drive into a sheet** — bulk job. drive source lists files.
  per-item reader downloads + extracts text (pdf-parse). transform =
  llm extract {name, university, last_job}. sink = append_rows.
- **send an email with the attached pdf** — attachment goes through ingest,
  agent calls send with the file ref.

## design

**router is the product.** every turn:

1. split the user message into capabilities (llm).
2. for each capability, retrieve top-k tools via embedding + bm25 + arg-fit
   scoring over the catalog.
3. llm rerank the top candidates.
4. expand with prerequisites (a "create event" tool likely needs a "find
   contact" tool).
5. filter by connected toolkits; surface missing ones for the user to connect.

mid-turn the agent can call `expand_tools` (add more tools), `discover_toolkit`
(find a new integration by name), or `request_connection` (prompt user to
auth). this is how it generalizes — nothing in the router or agent knows
about gmail or github specifically.

**bulk-jobs solves context.** if you ask for "all" or "last N>10" of
something, the agent calls `start_bulk_job` with a declarative spec. the
runner streams items, runs the per-item read + transform with a worker pool,
and writes to the sink in batches. the chat thread only sees progress events.

**state lives in apps, not packages.** packages return data or take
callbacks. server projects `AgentEvent`s into session state; web projects
the same events into ui state. adding a new event type touches three files.

**ui transparency.** the inspector drawer shows the routing trace — which
capabilities were detected, which tools scored where, why. judges (and
future debuggers) can see why the agent picked what it picked.

## adding a toolkit

just ask the chatbot. "connect slack" → the agent calls `discover_toolkit`,
creates the auth config on the fly, and prompts you to authenticate inline.
no dashboard step, no restart, no code changes.

if the toolkit has a non-standard pagination shape, drop an adapter at
`packages/executor/src/paginators/<slug>.ts`. otherwise nothing else to do.

