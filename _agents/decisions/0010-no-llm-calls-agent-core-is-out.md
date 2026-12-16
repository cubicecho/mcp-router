---
status: accepted
date: 2026-09-06
decision-makers: vantreeseba
---

# No LLM calls: agent-core is out

## Context and Problem Statement

`@cubicecho/agent-core` is the endpoint-agnostic half of an OpenAI-compatible agent
loop: capability negotiation, on-demand tool loading, streamed turns, a run-event bus
and a pooled `OpenAI` client. As a shared cubicecho package it is a natural thing to
reach for — the question was whether the router has anything for it to attach to. The
review is recorded in SPECS.md, "How the `@cubicecho/agent-*` packages are used".

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: keep `agent-core` out; the router makes no model calls | Chosen |
| Adopt `@cubicecho/agent-core` | It is an agent loop, and the router has no run to instrument; its one plausible module — normalizing downstream tool schemas at the aggregate — is a *client* concern, and a gateway should forward a server's schema faithfully |

## Decision Outcome

Chosen option: "keep `agent-core` out", because the router routes, it does not think:
there is no LLM call, no run, and no inference endpoint anywhere in it.

The client side is a separate decision and went the other way —
`@cubicecho/agent-mcp-pool` is adopted, because connecting to downstream servers is
exactly what the router does. What stays out is anything that would put a model in the
path; reopening requires the router growing an agent of its own.

### Consequences

* Good, because the dependency tree carries no `openai` package and no model
  credentials, and the gateway forwards downstream schemas faithfully instead of
  sanitizing them for an imagined consumer.
* Good, because "the router does not think" is a testable line: a change that needs a
  model call belongs in another project.
* Bad, because consumers get raw downstream schemas and must normalize them for their
  own inference endpoints.
* Revisit if the router ever grows an agent of its own.