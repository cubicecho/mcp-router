---
status: accepted
date: 2026-07-06
decision-makers: vantreeseba
---

# Workspace members run as isolated instances

## Context and Problem Statement

Workspaces (then called projects) expose a chosen subset of servers at their own
endpoint, and each member can override the server's `env`, `args`, `headers` or `url`
for that workspace only. If a member shared the base server's downstream connection,
the overrides would have nowhere to live per caller, and a workspace could not run a
server that is turned off globally.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: every member runs as its own instance, keyed `w:<workspace id>:<server id>` | Chosen |
| Members share the base server's instance | Overrides could not apply, and a workspace scope would drag in the base server's global enabled state |

## Decision Outcome

Chosen option: "every member runs as its own instance", because a workspace is then
fully independent: its overrides never touch the base server, and its scope is decided
by the workspace and the member alone.

The instance key is built by `server/src/gateway/instance-key.ts::workspaceInstanceKey`
and carries ids, never names, so a rename cannot tear an instance down (see
[0012 — Entities are keyed by id](0012-entities-are-keyed-by-id.md)). Overrides merge
over the base server config for that instance only (`env`/`headers` shallow-merged,
`args`/`url` replaced); effective enabled is `workspace.enabled && member.enabled`.
The contracts are the "Workspaces" row of SPECS.md, "Decisions (locked)", and "Config
tables".

### Consequences

* Good, because a workspace can run a server that is disabled globally, and two
  workspaces can run the same server with different env.
* Good, because `isBaseServerKey` filters member instances out of the base-server
  views, so the Servers page never shows them as duplicates.
* Bad, because each member holds its own downstream connection: a large workspace buys
  more children and more remote sessions than the base server alone.
* Revisit if connection count becomes a real cost on large installations.