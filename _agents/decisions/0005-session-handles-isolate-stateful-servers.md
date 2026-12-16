---
status: accepted
date: 2026-12-09
decision-makers: vantreeseba
---

# Session handles isolate stateful servers

## Context and Problem Statement

Issue #150: a server that keeps state between calls — Playwright's browser, a database
transaction — cannot be shared, because two agents on one instance overwrite each
other's state. The 2026-07-28 protocol has no session to key an instance on, and
subagents reach the router over their parent's one connection. Keying instances per
session would mean per-session downstream instances, the larger architecture change
SPECS.md, Phase 4 F7, describes.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: explicit session handles, per the spec's guidance on stateful tools | Chosen |
| Per-session (or per-request) downstream instances | A larger architecture change, and the 2026-07-28 protocol gives nothing to key an instance on |

## Decision Outcome

Chosen option: "explicit session handles", because the protocol's own guidance for
stateful tools is a tool pair the model can drive, and it needs no per-session
instances.

A server set to `isolation: 'handle'` gains `open_session` and `close_session` in its
listing, and every downstream tool gains a required `session_handle` argument. A call
takes the argument off and goes to the handle's own pool row
(`<instance>:h:<handle>`, `server/src/gateway/handles.ts::handleInstanceKey`), bound to
the credential that opened it; a handle closes on `close_session`, after the idle
timeout (30 minutes), when its instance goes away, and at shutdown. Only `tools/call`
is isolated; listings and resources reach the instance itself. The contracts are in
SPECS.md, "Session handles (`isolation: 'handle'`, issue #150)" and Phase 10.

### Consequences

* Good, because stateful servers work through a shared aggregate with no protocol
  change, and the model drives the lifecycle (`open_session` → calls → `close_session`).
* Good, because a downstream tool that already uses `open_session`, `close_session` or
  `session_handle` makes the listing fail naming the clash, instead of hiding a tool.
* Bad, because every tool of a handle-isolated server gains a required argument, and
  handles are state the router must track and reap.
* Revisit if the protocol grows a first-class session or identity the router can key
  instances on (F7's path), or if implicit keying lands (SPECS.md, Phase 10 H4).