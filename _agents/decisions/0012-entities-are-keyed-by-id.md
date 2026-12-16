---
status: accepted
date: 2026-11-27
decision-makers: vantreeseba
---

# Entities are keyed by id, with their natural keys beside

## Context and Problem Statement

Before the database, everything was keyed by name: one JSON file per server, workspaces
keyed by slug. Carried into the tables, name keys would make a rename or a re-slug a
teardown — the downstream instances, the activity history and every reference would
have to follow the new name. The pool keys its rows by a flat id anyway.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: a UUIDv7 `id` primary key on every table but the `settings` singleton, natural keys beside it as unique indexes | Chosen |
| Keep name and slug as the keys | A rename would tear down instances and lose activity; the file era's name keys are what the database was meant to outgrow |

## Decision Outcome

Chosen option: "keyed by id", because a rename then costs nothing: ids never change,
and names stay what they are best at — being read.

Every table but the `settings` singleton carries a UUIDv7 id (the defaults moved to
`uuidv7()` on 2026-12-01, a Postgres 18 feature), with name/slug unique indexes beside
it. The gateway keys instances by server id and `w:<workspace id>:<server id>` (see
[0004 — Workspace members run as isolated instances](0004-workspace-members-run-isolated-instances.md)),
and hand-written GraphQL fields about one server or workspace take `id` (SPECS.md,
Phase 9). Endpoints still expose servers by name — `/mcp/<name>`, the `<server>__`
prefixes, the UI's routes — reading names through
`server/src/gateway/endpoint-scope.ts`, so renaming a workspace's slug moves its
endpoint without restarting its members.

### Consequences

* Good, because renames and re-slugs are cheap updates, not teardowns, and no instance
  key holds a name that can change.
* Good, because the API's addressing is unambiguous: two servers with swapped names
  never collide on an id.
* Bad, because every field about one server or workspace takes an id, and the UI looks
  names up; ad-hoc SQL joins on ids read worse than joins on names.
* Revisit if ids leak into user-facing addresses or docs — they stay out: the UI's
  routes and the endpoints are name-shaped on purpose.