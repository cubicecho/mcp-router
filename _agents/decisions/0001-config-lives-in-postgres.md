---
status: accepted
date: 2026-11-27
decision-makers: vantreeseba
---

# The configuration lives in Postgres

## Context and Problem Statement

The router began with hand-editable JSON config files under `DATA_DIR/config`
(`settings.json`, `registries.json`, `servers/*.json`, `workspaces/*.json`), watched by
chokidar and written atomically. Issue #91 asked for one management API over the
configuration, and better-auth needs a database of its own anyway. Files give no
transactions (a workspace is a row plus its member list), no relations, and the file
watcher is a second source of truth racing the API's writes.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: Drizzle tables in Postgres, one row per entry, shapes validated by the shared zod schemas | Chosen |
| Keep the JSON files and layer the management API over them | Two sources of truth, no transactions, and better-auth still needs a database beside them |

## Decision Outcome

Chosen option: "Drizzle tables in Postgres", because one source of truth with
transactions is what the management API, better-auth and the workspace member list all
need.

The config lives in the tables in `server/src/db/tables/`; migrations are committed in
`server/drizzle/` and run on boot; PGlite is for tests only. On first boot against an
empty database the old `DATA_DIR/config` files are imported once and renamed
`*.imported`. The choice carries a version floor: server-kit's `prepareDatabase` (from
`server/src/index.ts`) waits for the database and refuses one older than Postgres 18,
and boot refuses a `DATABASE_URL` that is not a `postgres://` URL. The contracts are in
SPECS.md, "Decisions (locked)" (the Config row) and "Config tables".

### Consequences

* Good, because every write is a transaction the gateway reconciles from one `change`
  event, and auth (sessions, API keys, OIDC providers) sits in the same database.
* Good, because the shared zod schemas validate every row read, so a bad edit in SQL is
  caught at the next read rather than at a mysterious failure.
* Bad, because the router cannot run without a database: every deployment needs a
  Postgres 18 or newer beside it.
* Bad, because the secrets in the columns are readable by anyone who can read the
  database — see [0006 — Secrets are plaintext in the database](0006-secrets-are-plaintext-in-the-database.md).
* Revisit if a deployment need arises for running without Postgres; it was considered
  and refused — a file-based config is a non-goal in `_agents/vision.md`.