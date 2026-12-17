# Map

Where things are in MCP Router. This file lives at `_agents/map.md` and describes the
code as it is on this branch. What the concepts are is in
[domain-model.md](domain-model.md); why it is shaped this way, in
[decisions/](decisions/). Every path in it is written from the repo root, folders with a
trailing slash, so tools can follow it to the code.

## Running pieces

One Node process serves the MCP endpoints, the management API and the built web UI on
one port (3000 in the image). It keeps its config in Postgres and spawns or dials the
downstream servers it proxies.

```mermaid
flowchart LR
  client[MCP client] -->|streamable HTTP /mcp*| router[Router process]
  ui[Web UI] -->|GraphQL /graphql| router
  agent[Agent] -->|MCP /admin/mcp| router
  router -->|SQL| db[(Postgres 18+)]
  router -->|stdio| child[Stdio servers: npx / uvx children]
  router -->|streamable HTTP| remote[Remote MCP servers]
  router -->|HTTPS GET| registry[MCP registries]
  router -->|npm install| npm[npm / PyPI]
  router <-->|mDNS| lan[The LAN]
  router -->|OIDC| idp[OIDC provider]
```

In development the server runs alone on port 3001 (`npm run dev:server`) and Vite serves
the UI on port 3000, proxying `/mcp`, `/graphql`, `/sso` and `/api/auth` to it
(`app/vite.config.ts`). The dev Postgres is `docker-compose.dev.yml`, on port 5433.

## Packages

npm workspaces, plus the site, which is not one.

| Package | Is | Depends on |
|---|---|---|
| `shared/` (`@mcp-router/shared`) | the contract: zod schemas for config, registry responses and GraphQL input rules, and the types inferred from them | zod only |
| `server/` (`@mcp-router/server`) | the router: Express 5, the MCP gateway, GraphQL, auth, discovery | `shared/` |
| `app/` | the web UI: React 19, Vite, shadcn/ui, TanStack Router and Query | `shared/` |
| `site/` | the project's landing and docs site (Eleventy), with its own `site/package.json` and lock file | nothing here |

## Folders

One phrase per folder: the concept it holds. Tests live in the `__tests__/` folder of
the module they cover, named after it.

### `server/src/`

At its root only the two entry points, `server/src/index.ts` and
`server/src/recover.ts`; everything else is in a folder.

| Folder | Holds |
|---|---|
| `server/src/core/` | what every other folder reads: defaults, errors and error codes, version |
| `server/src/config/` | env flags and the config store (cached over the config tables; first-boot import of old config files) |
| `server/src/db/` | the Drizzle tables, the postgres-js client; server-kit's `prepareDatabase` waits for it and refuses one older than 18 |
| `server/src/http/` | the Express app (`server/src/http/app.ts::createApp`), the JSON error middleware, server timeouts |
| `server/src/auth/` | better-auth sign-in, API keys, the caller, the credential and origin guards |
| `server/src/sso/` | pairing an OIDC provider from a setup URL |
| `server/src/oauth/` | signing the router in to a remote server that needs a login: the OAuth client, its metadata and callback routes |
| `server/src/gateway/` | downstream MCP connections, the `/mcp*` endpoints, sessions, activity log, the UI's try-it calls, reconciling to the config |
| `server/src/installer/` | turns an install request into a server config (npm, PyPI, remote) |
| `server/src/registry/` | client for MCP registries |
| `server/src/discovery/` | LAN discovery: the router's endpoints and their mDNS announcements, and the servers found on the network |
| `server/src/graphql/` | the management schema at `/graphql` and `/admin/mcp`: generated CRUD, hand-written fields, write hooks, permissions, operation limits |
| `server/src/__tests__/` | tests of the entry points: booting `server/src/index.ts` as a process |
| `server/drizzle/` | the committed migrations, applied on boot |

### `shared/src/`

Flat files, one per part of the contract, all re-exported from `shared/src/index.ts`.

| File | Holds |
|---|---|
| `shared/src/config.ts` | config shapes: servers, workspaces, registries, settings |
| `shared/src/api.ts` | shapes the UI and GraphQL exchange: runtime state, install requests |
| `shared/src/registry.ts` | MCP registry API responses |
| `shared/src/wire.ts` | the HTTP statuses and error codes the router sends and the UI reads |
| `shared/src/defaults.ts`, `shared/src/consts.ts` | defaults and constants both sides read |

### `app/src/`

| Folder | Holds |
|---|---|
| `app/src/routes/` | file-based routes, one page each, with its story beside it |
| `app/src/components/ui/` | shadcn/ui primitives, no app logic |
| `app/src/components/domain/` | feature components, one folder per concept: `auth/`, `browse/`, `capability/`, `discovery/`, `endpoint/`, `key-value/`, `server/`, `workspace/` |
| `app/src/components/layouts/` | the app's frame |
| `app/src/components/` (loose files) | vendored layout and form shells shared by every page |
| `app/src/lib/` | the typed GraphQL client (`app/src/lib/api.ts`), Query hooks, and helpers with no UI |
| `app/src/storybook/` | the mocked API and fixture builders the stories use |

### Elsewhere

| Folder | Holds |
|---|---|
| `docs/` | user docs: the GraphQL API and configuration reference |
| `deploy/` | ready-made compose files and Portainer, Dockhand and QNAP templates for the published image |
| `site/src/` | the Eleventy site's pages, data and styles |
| `.github/workflows/` | CI, release and the Pages deploy |

## Architecture invariants

Rules the code's structure keeps, each with what enforces it. Domain rules are the
domain model's Invariants.

| Invariant | Enforced by |
|---|---|
| `shared/` shall depend on nothing but zod: never on `server/` or `app/`. | `shared/package.json` (its dependencies) |
| `app/` shall never depend on `server/`; it reaches the server only over HTTP. | `app/package.json` (its dependencies) |

## Entry points

| Entry | Starts or exposes |
|---|---|
| `server/src/index.ts` | the server: boot, migrations, the gateway, mDNS, the HTTP listener |
| `server/src/recover.ts` | a one-off script that prints a one-time sign-in link for the oldest admin |
| `server/src/graphql/write-schema.ts` | prints the GraphQL schema for codegen |
| `app/src/main.tsx` | the web UI |
| `shared/src/index.ts` | the contract's exports |

The HTTP routes, all mounted in `server/src/http/app.ts::createApp`:

| Route | Is |
|---|---|
| `/mcp`, `/mcp/<name>`, `/mcp/w/<slug>` | the aggregate, per-server and workspace endpoints (`server/src/gateway/routes.ts`) |
| `/graphql` | the management API |
| `/admin/mcp` | the same management as MCP tools |
| `/healthz` | health, with no credential |
| `/oauth/client-metadata.json`, `/oauth/callback` | a remote server's login (`server/src/oauth/routes.ts`) |
| `/sso/start`, `/api/auth/...` callback | the OIDC sign-in redirects (server-kit's `mountAuthRedirects`); better-auth's other REST routes are not mounted |
| anything else | the built UI from `app/dist/`, when it exists |

## Outside systems

| System | Direction | Through |
|---|---|---|
| Postgres 18+ | read and write | `server/src/db/`, `server/src/config/store.ts` |
| MCP registries | read (HTTP GET) | `server/src/registry/client.ts` |
| npm and PyPI | read: `npm install` into `DATA_DIR`, `uvx` at spawn | `server/src/installer/installer.ts` |
| Downstream MCP servers | both: stdio children and streamable HTTP | `server/src/gateway/` via `@cubicecho/agent-mcp-pool` |
| Remote servers' OAuth servers | both | `server/src/oauth/` |
| OIDC providers | both: sign-in, Dynamic Client Registration when pairing | `server/src/auth/`, `server/src/sso/` |
| The LAN | both: announces the router, finds servers (mDNS) | `server/src/discovery/`, `server/src/index.ts` via `@cubicecho/mcp-discovery` |

## Generated and vendored

Not edited by hand. There is no `.gitattributes` yet, so the generated paths in git are
not marked `linguist-generated`.

| Path | Made by | In git |
|---|---|---|
| `server/src/__generated__/schema.graphql` | `npm run codegen` (server: `server/src/graphql/write-schema.ts`) | no |
| `app/src/__generated__/` | `npm run codegen` (app: graphql-codegen, `app/codegen.ts`) | no |
| `app/src/routeTree.gen.ts` | the TanStack Router Vite plugin, on `npm run dev` or `npm run build` | yes |
| `server/drizzle/` | `npm run db:generate` (drizzle-kit) after a table change | yes: the migrations run on boot; a released one is never regenerated |
| `app/dist/` | `npm run build` | no |
| `app/storybook-static/` | `npm run build-storybook` | no |
| `coverage/` | `npm run test:coverage` | no |
| `site/_site/` | the Eleventy build in `.github/workflows/pages.yml` | no |
| `app/src/components/ui/` | the shadcn/ui CLI (vendored, then owned) | yes |

## Deployment

| Environment | Runs on | Released by |
|---|---|---|
| Production | the Docker image (`Dockerfile`, `node:26-slim`, runs as `node`) for `linux/amd64` and `linux/arm64`, beside Postgres 18 (`docker-compose.yml`, `deploy/`) | `.github/workflows/release.yml`: semantic-release on `main` after CI passes, pushing to Docker Hub and `ghcr.io/cubicecho/mcp-router` |
| Development | `npm run dev` against `docker-compose.dev.yml` | — |
| Project site | GitHub Pages | `.github/workflows/pages.yml` on a push to `main` that touches `site/` |
