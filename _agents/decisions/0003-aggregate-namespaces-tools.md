---
status: accepted
date: 2026-07-03
decision-makers: vantreeseba
---

# The merged endpoint namespaces names as `<server>__<tool>`

## Context and Problem Statement

The point of the router is one endpoint for every MCP server. Merging many servers'
tools, resources, resource templates and prompts into one listing collides the moment
two servers ship the same name, and a call arriving at the merged endpoint has to be
routeable back to the owning server.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: per-server routes plus a merged aggregate with `<server>__`-namespaced names | Chosen |
| Per-server routes only | Every client would have to configure every server separately — the problem the router exists to solve |
| A merged endpoint without namespacing | Name collisions across servers, and no way to route a call back to its server |

## Decision Outcome

Chosen option: "per-server routes plus a namespaced aggregate", because one URL can
then serve any client while every name stays routable to its owning server.

`/mcp/<name>` proxies one server; `/mcp` merges all enabled servers with every tool,
resource, resource template and prompt name prefixed `<server>__`, and calls,
completions and subscriptions strip the prefix and route to the owning instance.
Splitting is longest-prefix-first (`server/src/gateway/naming.ts::splitNamespacedName`),
because a foreign client can invent a name that itself contains `__`. Workspaces reuse
the same scheme over their members. The exposure decision is the "Exposure" row of
SPECS.md, "Decisions (locked)".

### Consequences

* Good, because a client needs one URL and one key, and collisions are impossible.
* Good, because the scheme covers resources, templates and prompts too, and the URIs
  inside a tool result are namespaced so a link reads back through the aggregate.
* Bad, because names grow long — the downstream pool truncates at 64 characters for
  OpenAI's function-name limit, which is why the splitting stays in this repo rather
  than adopting the pool's (SPECS.md, "How the `@cubicecho/agent-*` packages are
  used").
* Revisit if the MCP protocol grows a native way to multiplex several servers under
  one endpoint without renaming.