---
status: accepted
date: 2026-12-08
decision-makers: vantreeseba
---

# mcp-host serves both protocol eras

## Context and Problem Statement

The `/mcp*` endpoints hand-rolled what the protocol eras need: sessions for 2025
clients, stateless handling for 2026-07-28, an SSE event store for `Last-Event-ID`
resumption, idle timeouts and session caps — machinery that had already been rewritten
once (SPECS.md, Phase 5 H1 and H3, both marked superseded). `@cubicecho/mcp-host` is
the cubicecho package that owns SDK v2 serving on both eras.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: every exposed endpoint is an `@cubicecho/mcp-host` handler | Chosen |
| Keep the hand-rolled endpoints and their session machinery | Sessions, resumption and the legacy policy are mcp-host's job — and this repo has already rewritten them once |

## Decision Outcome

Chosen option: "mcp-host handlers", because one library then owns sessions, the event
store, idle timeouts and caps for both eras, tested upstream, while this repo keeps
only what is its own: namespacing, routing and the downstream pool.

Each endpoint (`/mcp`, `/mcp/<name>`, `/mcp/w/<slug>`) is one mcp-host handler
(`server/src/gateway/endpoint.ts::McpEndpoint`): a 2026-07-28 request is stateless, a
2025 client gets `legacy: 'sessions'`. The handlers are low-level request handlers, so
a `tools/call` returns through `server.projectCallToolResult` with the schema the
listing advertised (`server/src/gateway/output-schemas.ts`). Downstream clients come
from `@cubicecho/agent-mcp-pool` 5 — SDK v2 `Client`s typed from
`@modelcontextprotocol/client`, error classes from mcp-host — and
`@modelcontextprotocol/sdk` is never added back. `/admin/mcp` is graphql-mcp 4 on
mcp-host. The contracts are in SPECS.md, "MCP endpoints (streamable HTTP, API key)".

### Consequences

* Good, because session lifecycle, `Last-Event-ID` resumption and the 2025/2026 split
  are the library's, not this repo's to maintain.
* Good, because `handler.notify` reaches exactly one endpoint's sessions, which is
  what relaying downstream notifications wants.
* Bad, because endpoint code follows mcp-host's handler model — low-level handlers,
  results projected through `projectCallToolResult` — and `sessionIdleTimeoutMs` /
  `maxSessions` are fixed per handler, so an edit builds a new handler for new
  sessions while the old one keeps its sessions until they end.
* Neutral, because past `maxSessions` a new 2025 session is refused 503 instead of the
  least-recently-active one being evicted, as the hand-rolled code did, and the cap is
  per endpoint (per handler) rather than router-wide. This is intended: refusing never
  ends a live client's session behind its back, eviction would let any keyed client
  push out another's session, and sessions are mcp-host's to own.
* Revisit if mcp-host cannot carry a behaviour the endpoints need.