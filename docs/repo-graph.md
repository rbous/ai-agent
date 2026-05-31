# mini-rube v2 Architecture Graph

This graph summarizes how the repo works at runtime and where each package fits.

## Package Dependency Graph

```mermaid
flowchart TD
  composio["@mini-rube/composio<br/>Composio SDK wrapper<br/>toolkit registry, auth links, raw tools"]
  router["@mini-rube/tool-router<br/>catalog indexing and routing<br/>embeddings + BM25 + argument fit"]
  executor["@mini-rube/executor<br/>tool execution wrapper<br/>errors, retry, pagination, cancellation"]
  bulk["@mini-rube/bulk-jobs<br/>bulk pipelines<br/>source -> read -> transform -> sink"]
  agent["@mini-rube/agent<br/>LLM turn runtime<br/>prompt, routed tools, expand_tools, bulk bridge, AgentEvent"]
  server["@mini-rube/server<br/>Bun HTTP API<br/>bootstrap, sessions, SSE, state, job handles"]
  web["@mini-rube/web<br/>React UI<br/>chat, connections, traces, jobs, uploads"]

  composio --> router
  composio --> executor
  composio --> bulk
  executor --> bulk
  router --> bulk
  router --> agent
  executor --> agent
  bulk --> agent
  composio --> agent
  agent --> server
  bulk --> server
  composio --> server
  router --> server
  executor --> server
  agentEvents["@mini-rube/agent/events<br/>shared wire types only"]
  agentEvents --> web
```

## Chat Turn Flow

```mermaid
sequenceDiagram
  participant User
  participant Web as React Web App
  participant Server as Bun Server
  participant State as Server State
  participant Agent as Agent Runtime
  participant Router as Tool Router
  participant Executor as Executor
  participant Composio as Composio
  participant Bulk as Bulk Jobs

  User->>Web: Send chat message
  Web->>Server: POST /api/chat { messages }
  Server->>Server: Resolve session cookie
  Server->>Composio: List connected accounts
  Server->>Server: Attach session uploads
  Server-->>Web: Open SSE stream

  Server->>Agent: runAgentTurn(...)
  Agent->>Router: routeTools(user message, connected toolkits)
  Router->>Router: split capabilities
  Router->>Router: search catalog
  Router->>Router: filter disconnected toolkits
  Router->>Router: add prerequisite read tools
  Router-->>Agent: selected tools + missing connections + trace
  Agent-->>Server: AgentEvent routing-trace
  Server->>State: applyEvent(routing-trace)
  Server-->>Web: SSE routing-trace

  Agent->>Agent: build system prompt
  Agent->>Agent: expose routed tools + expand_tools + start_bulk_job

  alt Model calls a routed tool
    Agent->>Executor: executeTool(toolSlug, args)
    Executor->>Composio: rawExecute(toolSlug, userId, args)
    Composio-->>Executor: data or error
    Executor-->>Agent: ExecResult
    Agent-->>Server: tool-call-start/result/error events
    Server->>State: applyEvent(tool event)
    Server-->>Web: SSE tool event
  end

  alt Model needs more tools
    Agent->>Router: expand_tools(query)
    Router-->>Agent: newly routed tools
    Agent-->>Server: expand-tools event
    Server-->>Web: SSE expand-tools
    Agent->>Agent: continue in next expansion round
  end

  alt Model starts bulk job
    Agent->>Bulk: startJob(JobSpec)
    Bulk-->>Agent: JobHandle
    Agent-->>Server: bulk-job-started/progress/artifact/complete events
    Server->>State: applyEvent(job event)
    Server-->>Web: SSE job event
  end

  Agent-->>Server: text-delta events
  Server->>State: applyEvent(text where relevant)
  Server-->>Web: SSE text-delta
  Agent-->>Server: done
  Server-->>Web: SSE done, close stream
```

## Data and Event Projection Graph

```mermaid
flowchart LR
  userMsg["User message"]
  uploads["Session uploads"]
  connected["Connected toolkits"]
  catalog["data/tool-index.json<br/>tool catalog cache"]
  route["RouteResult<br/>selected tools<br/>missing connections<br/>capabilities"]
  prompt["System prompt<br/>date, toolkits, attachments, rules, routed slugs"]
  model["LLM streamText"]
  events["AgentEvent stream"]
  sse["SSE response<br/>data: JSON frames"]
  serverState["apps/server/src/state.ts<br/>session projection"]
  webReducer["apps/web/src/state/chat-store.ts<br/>UI projection"]
  ui["Rendered UI<br/>chat, trace, calls, jobs, artifacts"]

  userMsg --> route
  connected --> route
  catalog --> route
  route --> prompt
  uploads --> prompt
  prompt --> model
  model --> events
  events --> sse
  events --> serverState
  sse --> webReducer
  webReducer --> ui
  serverState --> views["state view routes<br/>/api/tool-calls<br/>/api/route-trace<br/>/api/artifacts"]
```

## Bulk Job Pipeline

```mermaid
flowchart TD
  spec["JobSpec<br/>source, perItem, sink, safety, caps"]
  source["fetchSource<br/>execute source tool<br/>optional pagination"]
  caps["applyCaps<br/>user max + global max"]
  canary{"Requires canary?"}
  preview["runCanary<br/>first N reader + transform rows"]
  wait["pending_confirmation<br/>wait for confirmCanary"]
  reader["Reader<br/>identity or toolRead"]
  transform["Transform<br/>passthrough or LLM extract"]
  pool["Worker pool<br/>bounded concurrency"]
  sink["Sink<br/>collect or Google Sheets"]
  artifact["Artifact event<br/>sheet/file metadata"]
  result["JobResult<br/>completed, failed, errors, rows, summary"]
  events["Bulk AgentEvents<br/>started, progress, preview, artifact, complete"]

  spec --> source --> caps --> canary
  canary -- yes --> preview --> wait --> reader
  canary -- no --> reader
  reader --> transform --> pool --> sink --> result
  sink --> artifact
  preview --> events
  artifact --> events
  result --> events
```

## Extension Points

```mermaid
flowchart TD
  toolkit["Add toolkit"]
  bootstrap["apps/server/src/bootstrap.ts<br/>registerToolkit"]
  env["New AUTH_CONFIG env var"]
  reindex["Rebuild data/tool-index.json"]
  paginator{"Non-standard pagination?"}
  adapter["packages/executor/src/paginators/<toolkit>.ts"]
  done["No router, agent, server route, or UI changes required"]

  toolkit --> bootstrap --> env --> reindex --> paginator
  paginator -- yes --> adapter --> done
  paginator -- no --> done

  event["Add AgentEvent"]
  eventType["packages/agent/src/events.ts"]
  emit["Emit from runtime/package"]
  serverProjection["apps/server/src/state.ts"]
  webProjection["apps/web/src/state/chat-store.ts"]
  labels["apps/web/src/labels.ts if user-facing copy"]

  event --> eventType --> emit --> serverProjection --> webProjection --> labels
```
