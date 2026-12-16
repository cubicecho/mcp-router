# Conventions

How MCP Router does things where the shared standards don't decide, or where it decides
differently. This file lives at `_agents/conventions.md`. `AGENTS.md` links to it, which
makes these the project's written rules: they override the `coding-standards`
preferences for this project.

The rules every change follows day to day (the `shared/` contract, validating at
boundaries, `ConfigStore` writes, child processes, frontend layout, stories as tests)
are in `AGENTS.md` under Key Conventions and Code Style; they are not repeated here.
No exceptions to the shared standards have been agreed yet.

## Dependencies

Which library does each job, so a change doesn't add a second one for the same job. A
choice made among alternatives links its decision record.

| Job | Use | Avoid | Why |
|---|---|---|---|
| Schemas and validation | zod, in `shared/src/` | hand-written types zod can infer; a second validator | one contract for server and app |
| Exposing MCP endpoints | `@cubicecho/mcp-host` | `@modelcontextprotocol/sdk` | [0009 — mcp-host serves both protocol eras](decisions/0009-mcp-host-serves-both-protocol-eras.md) |
| Reaching downstream MCP servers | `@cubicecho/agent-mcp-pool`, typing its clients from `@modelcontextprotocol/client` | `@modelcontextprotocol/sdk`; dialing a transport by hand | [0009](decisions/0009-mcp-host-serves-both-protocol-eras.md) |
| MCP error classes | `ProtocolError`, `SdkError` from `@cubicecho/mcp-host` | the client package's own copies | the router crosses a downstream failure to its caller as mcp-host's `ProtocolError` (`server/src/gateway/track.ts`) |
| Management tools over MCP | `@cubicecho/graphql-mcp` at `/admin/mcp` | hand-written MCP tools that repeat GraphQL fields | [0002 — management is GraphQL](decisions/0002-management-is-graphql-not-rest.md) |
| GraphQL | graphql-yoga, `@vantreeseba/drizzle-graphql` for CRUD, `@vantreeseba/graphql-casl` for permissions | a REST route | [0002](decisions/0002-management-is-graphql-not-rest.md) |
| HTTP | Express 5, with `@cubicecho/server-kit/http` | another framework | the org's server kit |
| Database queries | Drizzle over postgres-js (`server/src/db/client.ts`) | `pg` for queries | one pool, one driver |
| The single-router lock | `pg`, only in `server/src/db/lock.ts`, a client of its own for server-kit's `holdPostgresLock` | — | the lock needs a dedicated session, never a pooled one |
| Tests' database | PGlite (`server/src/db/__tests__/test-db.ts`) | PGlite anywhere outside tests | [0001 — config lives in Postgres](decisions/0001-config-lives-in-postgres.md) |
| Sign-in and keys | better-auth with `@better-auth/api-key` and `@better-auth/sso`, through `@cubicecho/graphql-better-auth` | better-auth's REST routes | [0007 — better-auth endpoints are GraphQL fields](decisions/0007-better-auth-endpoints-are-graphql-fields.md) |
| mDNS | `@cubicecho/mcp-discovery` | `bonjour-service` directly (installed only for mcp-discovery) | [0011 — mDNS without catalog or server cards](decisions/0011-mdns-without-catalog-or-server-cards.md) |
| UI data | TanStack Query over the typed documents in `app/src/lib/api.ts` | raw `fetch` in components | |
| UI routing and forms | TanStack Router (file-based), TanStack Form (`app/src/components/app-form.tsx`) | another router or form library | |
| UI primitives | shadcn/ui in `app/src/components/ui/`, lucide-react icons | another component kit | |
| Lint and format | Biome (`biome.json`, `no-negation.grit`) | ESLint, Prettier | |
| Tests | Vitest; supertest for HTTP; Storybook plays in Chromium for the app | Jest | |

## House rules

- Parsing input: `server/src/core/validation.ts::parseOrThrow`, not server-kit's, which
  names neither the field nor what was parsed (cubicecho/server-kit#22).
- Errors to a caller: a code from `shared/src/wire.ts::ErrorCode`; HTTP statuses from
  `shared/src/wire.ts::HttpStatus`, never a bare number.
- Defaults and constants: tunables in `shared/src/defaults.ts` (the contract's) or
  `server/src/core/defaults.ts` (the server's), facts that could not be otherwise in
  `shared/src/consts.ts`.
- Shared helpers live in: `shared/src/` when both sides need them, else
  `server/src/core/` or `app/src/lib/`.
- Test helpers live in: `server/src/db/__tests__/test-db.ts` (the database) and
  `app/src/storybook/` (the mocked API and fixtures).
