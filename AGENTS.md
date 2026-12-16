# AGENTS.md — MCP Router

MCP Router is an MCP gateway: it installs MCP servers from registries (default:
the official registry at registry.modelcontextprotocol.io) or directly from
npm, runs stdio servers as lazily-spawned child processes (or proxies remote
streamable-HTTP servers), and re-exposes each one over streamable HTTP at
`/mcp/<name>` plus a merged aggregate at `/mcp` with `<server>__`-namespaced
tools. **Workspaces** are custom aggregates — a chosen subset of servers at
`/mcp/w/<slug>` with optional per-workspace param overrides, each member running
as an isolated instance independent of the server's global state. Configuration
lives in Postgres (Drizzle, `DATABASE_URL`, required; PGlite only in tests), managed through
GraphQL at `/graphql` (and as MCP tools at `/admin/mcp`); there is no REST API. A React web UI over it
manages registries, installs, workspaces, and per-server env vars/API keys.

**Read [`SPECS.md`](SPECS.md) first** — it holds the locked design decisions,
config-file/API contracts, and the itemized work list.

Monorepo (npm workspaces): `shared/` (zod schemas + types — the contract),
`server/` (Express 5 + `@cubicecho/mcp-host`), `app/` (React + Vite + shadcn/ui).

`server/src/` holds only `index.ts` (the entry) at its root; everything else is in a folder:

| Folder | Holds |
| --- | --- |
| `core/` | what every other folder reads: defaults, errors and error codes, version |
| `config/` | env flags and the config store (cached over the config tables; first-boot import of old config files) |
| `db/` | the Drizzle tables, the postgres-js client; server-kit's `prepareDatabase` waits for it and refuses one older than 18 |
| `http/` | the Express app (`createApp`), the JSON error middleware, server timeouts |
| `auth/` | better-auth sign-in, API keys, the caller, the credential and origin guards |
| `sso/` | pairing an OIDC provider from a setup URL |
| `gateway/` | downstream MCP connections, the `/mcp*` endpoints, sessions, activity log, the UI's try-it calls, reconciling to the config |
| `installer/` | turns an install request into a server config (npm, PyPI, remote) |
| `registry/` | client for MCP registries |
| `discovery/` | LAN discovery: the router's endpoints and their mDNS announcements, and the servers found on the network |
| `graphql/` | the management schema at `/graphql` and `/admin/mcp`: generated CRUD, hand-written fields, write hooks, permissions, operation limits |

Tests live in the `__tests__/` folder of the module they cover, named after it.

## Commands

All from the workspace root.

```bash
# Dev
npm run db:up            # a Postgres for dev on localhost:5433 (docker-compose.dev.yml); db:down stops it
npm run dev              # server (watch) + Vite dev server, concurrently
npm run dev:server       # Express + MCP gateway only (port 3001)
npm run dev:app          # Vite dev server only (port 3000, proxies /mcp and /graphql)

# Quality — run before every commit; CI fails otherwise
npm run codegen          # server prints __generated__/schema.graphql, then the app's typed documents (both gitignored)
npm run check            # codegen + biome check (writes safe fixes) + tsc --noEmit for all packages; CI runs `biome ci`
npm run check:fix        # biome with auto-fix
npm run lint / lint:fix  # biome lint only
npm test                 # vitest run: server (node), app (jsdom), then the stories in Chromium
npm run test:watch       # vitest watch
npm run storybook        # Storybook dev server (port 6006)
npm run build-storybook  # static Storybook into app/storybook-static
npx playwright install chromium   # once per machine — the stories project needs it

# Build / deploy
npm run build            # codegen → app vite build (the server has no build step)
npm run start            # node server/src/index.ts (serves app/dist)
npm run build:docker     # docker build -t mcp-router .
docker build --target headless -t mcp-router:headless .   # the server without the web UI
docker compose up        # the container beside its Postgres (postgres:18); named volumes for /data and the database
```

## Tech Stack

| Choice | Why |
| --- | --- |
| **Biome** | Single formatter+linter; enforces `useImportType`, `noUnusedImports` |
| **Express 5 + `@cubicecho/mcp-host` upstream, SDK v2 downstream** | The exposed `/mcp*` endpoints are SDK v2 servers served by mcp-host on both protocol eras: a 2026-07-28 request is stateless, and a 2025 client gets a session (`legacy: 'sessions'`, with mcp-host's event store, idle timeout and cap). `gateway/endpoint.ts` holds one handler per endpoint, so `handler.notify` reaches that endpoint's sessions and nobody else's. Handlers are low-level `setRequestHandler`s, so a `tools/call` returns through `server.projectCallToolResult` with the schema the listing advertised (`gateway/output-schemas.ts`) — that is what hands a 2025 client `{ result }` where its listing wrapped a non-object `outputSchema`. Downstream servers are reached through `@cubicecho/agent-mcp-pool` 5, which hands out SDK v2 `Client`s (`@modelcontextprotocol/client`, the one SDK package listed: the pool's peer, and the client-side OAuth): type them from there, take error classes (`ProtocolError`, `SdkError`) from `@cubicecho/mcp-host`, and cross a downstream failure to the caller as a `ProtocolError` with its code (`gateway/track.ts`). Never add `@modelcontextprotocol/sdk` back. `/admin/mcp` is graphql-mcp 4 on mcp-host |
| **Drizzle 1.0.0-rc.5 + Postgres** | Tables in `server/src/db/tables/`; `npm run db:generate` writes a migration into `server/drizzle/` (committed), run on boot. Boot refuses to start unless `DATABASE_URL` is a `postgres://` URL, then waits for it and refuses a server older than 18 (server-kit's `prepareDatabase`). PGlite is a dev dependency, for tests only. `ConfigStore` emits `change` after its writes; other writers call `store.reload()`. Secrets plaintext in the database |
| **Node 26 type stripping** | Node 26 everywhere (`engines`, CI, `node:26-slim`). The server runs its `.ts` sources directly in dev, prod and Docker (`node server/src/index.ts`); there is no server build and `tsc` only checks (`noEmit`). `shared/` is imported as raw `.ts` through its workspace link — so **use `.ts` extensions in all relative imports** in `server/` and `shared/`, and erasable syntax only |
| **Vite + React 19 + shadcn/ui + TanStack Router/Query** | Same frontend stack as sibling repos (philotes); the UI talks GraphQL through typed documents from codegen's client preset (`app/codegen.ts`) |
| **better-auth (sessions) + API keys** | A new router is set up from its sign-in page with an email address and a setup code (`SETUP_CODE`, or one logged at boot; `OPEN_SETUP=true` drops the code for 15 minutes); that first account is the admin. The operator then signs in through OIDC (`OIDC_ISSUER`, or a provider paired from a setup URL) or with a one-time sign-in link made on another device (`createSignInLink`); `server/src/recover.ts` prints one for the oldest admin. Sessions in Postgres, `BETTER_AUTH_SECRET` required in production. Machines send an `@better-auth/api-key` key (`Authorization: Bearer` or `x-api-key`); the proxied `/mcp*` take keys only, unless an admin turns on the `openMcp` setting, which opens them without one while the router's address is private. The caller role (`operator`/`agent`) comes from the credential in `createContextFactory`, and graphql-casl permissions key on it. better-auth's endpoints are GraphQL fields via `@cubicecho/graphql-better-auth`, never its REST routes. The old router token is imported on boot as a key |

## Key Conventions

**The `shared/` package is the contract.** Config shapes, registry API
responses, and the rules the GraphQL inputs are checked against are zod schemas in `shared/src/`. Server
validates with them at every boundary (config load, GraphQL inputs, registry responses);
the app imports the inferred types via `@mcp-router/shared`. Never duplicate
these shapes — extend the schema and let types flow.

**Type inference — never hand-write types zod can infer:**
```typescript
export type ServerConfig = z.infer<typeof serverConfigSchema>;
```

**Validate at boundaries, trust inside:**
```typescript
const request = parseOrThrow(installRequestSchema, input, 'Install'); // throws BAD_USER_INPUT
```

**Never swallow errors:**
```typescript
try {
  await client.connect(transport);
} catch (cause) {
  throw new Error(`Failed to connect to server "${name}"`, { cause });
}
```

**Config writes go through `ConfigStore`** (or a transaction followed by
`store.reload()`): a multi-row write is one transaction, and rows are
validated with the shared schemas when read back. Every write and reload
emits `change`, and `reconcileOnChange` (`gateway/reconcile.ts`, wired in index.ts and
the GraphQL test harnesses) reconciles the gateway from it; a resolver that needs
the gateway settled before it answers awaits `applyConfig` after the write. Tests use a PGlite
`memory://` database from `server/src/db/__tests__/test-db.ts`: one per file
(`beforeAll`), `resetTestDb` between tests.

**Child processes:** always `execFile`/`spawn` with arg arrays — never string
interpolation into a shell. Downstream env = explicit allowlist (`PATH`,
`HOME`, …) + the server's configured `env`, not full `process.env`.

**Frontend:** shadcn/ui primitives in `app/src/components/ui/` (no app logic
there); feature components in `app/src/components/domain/<concept>/` (`server`, `workspace`,
`capability`, `endpoint`, `key-value`, `browse`, `auth`, `discovery`), never loose in `domain/`; file-based routes
in `app/src/routes/`; `@/` maps to `app/src/`. Data fetching via TanStack
Query hooks wrapping the typed client in `src/lib/api.ts` — no raw `fetch` in
components. Invalidate the relevant query keys after every mutation. The client
sends each operation to `/graphql` as a `graphql()` document in `api.ts`, typed
by codegen (`app/src/__generated__/`, run `npm run codegen` after changing a
document or the server schema); JSON columns are read through the shared config
schemas there. The try-it calls are mutations too (`callServerTool`,
`readServerResource`, `getServerPrompt` and their workspace forms).

## Code Style

- Biome-enforced: single quotes, semicolons, trailing commas, 2-space indent,
  120 line width, `import type` for type-only imports, arrow parens always
- Files `kebab-case.ts(x)`; components `PascalCase`; vars/functions
  `camelCase`; types/interfaces `PascalCase`; true constants
  `SCREAMING_SNAKE_CASE`
- Prefix unused params with `_`
- `unknown` over `any` (`noExplicitAny` is an error)
- Tests in `__tests__/` next to source or `*.test.ts(x)`; Vitest
  `describe`/`it`/`expect`
- **Stories are tests.** Every app-owned component and route has an
  `x.stories.tsx` beside it (none for `components/ui/` or the vendored shells in
  `components/*.tsx`). Each story is one state, has a `play` that asserts it by
  role and name, and must pass axe (`a11y.test: 'error'`). The API is mocked per
  story through `parameters.api` (`app/src/storybook/mock-api.ts`), keyed by
  GraphQL operation name (`Servers`, `UpdateServer`) and answered with its
  `data`, which the mock runs through the printed schema; data comes from the
  builders in `app/src/storybook/fixtures.ts`; a route story sets
  `parameters.route` and renders the real route tree

## Git

- `git pull --no-rebase` (merge, not rebase)
- Do not add `Co-Authored-By` trailers to commit messages
- Run `npm run check` and `npm test` before every commit
- Use **Conventional Commits** (`feat: …`, `fix: …`, `chore: …`, breaking
  changes via `!` or `BREAKING CHANGE:`) — semantic-release derives versions
  and Docker image tags from commit messages on `main`

## CI / Release

- `.github/workflows/ci.yml` — check + test + build on every push/PR to `main`
- `.github/workflows/release.yml` — after CI succeeds on `main`,
  semantic-release cuts a GitHub release and pushes the Docker image to
  `ghcr.io/<repo>` and Docker Hub (`$DOCKERHUB_USERNAME/mcp-router`), tagged
  `latest` + the semver, and the headless image (the `headless` Dockerfile
  stage: the server without `app/dist`) as `headless-latest` + `headless-<semver>`.
  Requires repo secrets `DOCKERHUB_USERNAME` and
  `DOCKERHUB_TOKEN`.

## Finding code

Prefer an LSP (definitions/references) over grep when navigating the codebase.
