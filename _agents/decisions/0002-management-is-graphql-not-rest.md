---
status: accepted
date: 2026-11-27
decision-makers: vantreeseba
---

# Management is GraphQL, not REST

## Context and Problem Statement

The management REST API under `/api` grew route by route: every feature meant new
routes, new DTOs and new client code, nothing described the whole surface, and agents
had no way to discover it. Issue #91 asked for one management API that the UI, agents
and the MCP world could all use.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: GraphQL at `/graphql`, plus the `/admin/mcp` MCP door | Chosen |
| Keep and extend the REST API under `/api` | Route-by-route growth with no schema; agents cannot discover it, and every new feature costs routes plus DTOs plus client code |

## Decision Outcome

Chosen option: "GraphQL at `/graphql` plus `/admin/mcp`", because one schema serves the
UI, agents and MCP clients, and the codegen pipeline types it end to end.

The schema is drizzle-graphql `buildSchema` over the config tables plus hand-written
fields for what no table holds (`server/src/graphql/`); `/admin/mcp` serves the
`ADMIN_TOOLS` from it over MCP. The REST API is gone — `server/src/api/` was deleted,
and each old route's replacement field is tabled in SPECS.md, "No REST API". The
remaining HTTP doors (`/mcp*`, the auth and origin guards) still refuse with the JSON
envelope. The contracts are in SPECS.md, "Management GraphQL (`/graphql`) and its MCP
door (`/admin/mcp`)".

### Consequences

* Good, because one permissioned schema means one place where permissions live
  (graphql-casl) and one error shape (`extensions.code` from the shared `ErrorCode`).
* Good, because the UI's typed documents are generated from the served schema
  (`npm run codegen`), and agents get management as MCP tools for free.
* Bad, because existing REST integrations break; the old-route → field table in
  SPECS.md is the migration path.
* Revisit if a consumer needs REST and GraphQL cannot serve it.