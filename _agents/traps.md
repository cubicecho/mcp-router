# Traps

Things in MCP Router that have already caught someone. This file lives at
`_agents/traps.md`. Read the entries for the area you are about to change. When the code
is fixed so a trap can no longer happen, remove its entry.

Traps an operator meets when deploying or upgrading (Postgres 17 to 18, the data
folder's owner, the router token, OIDC from 3.x) are in `README.md` under Quickstart;
these are the ones met while working on the code.

## A proxied tool result that skips the listed schema

- **Symptom:** an SDK v2 client rejects the whole `tools/list`, or a 2025 client gets a
  tool's result unwrapped, when a downstream tool's `outputSchema` root is not an object
  (the GitHub MCP server lists some).
- **Cause:** mcp-host wraps such a schema for 2025 clients, and the call's
  `structuredContent` must be wrapped to match. That happens only when the result goes
  out through `server.projectCallToolResult` with the schema the listing advertised.
- **Avoid it by:** returning every proxied `tools/call` through
  `server.projectCallToolResult(result, outputSchemas.of(...))`, as both proxies do; a new
  call path takes the schema from `server/src/gateway/output-schemas.ts::OutputSchemas`.
- **Where:** `server/src/gateway/output-schemas.ts`, `server/src/gateway/direct-proxy.ts`,
  `server/src/gateway/aggregate-proxy.ts` · Tracked as: cubicecho/mcp-router#155 (the tests
  cover the aggregate and per-server endpoints, not a workspace)

## A server mutation in the UI that leaves workspaces stale

- **Symptom:** after a server is installed, changed, restarted or deleted, a workspace
  page keeps listing the old server's tools, resources and prompts for up to a minute.
- **Cause:** a workspace lists its members' capabilities under its own query key, which
  invalidating only the server keys does not touch.
- **Avoid it by:** having every mutation that changes a server invalidate
  `app/src/lib/queries.ts::SERVER_CHANGE_KEYS`, never a hand-picked subset.
- **Where:** `app/src/lib/queries.ts` · Tracked as: cubicecho/mcp-router#156 (one
  mutation is tested today)

## Two copies of graphql in the server tests

- **Symptom:** server tests fail with graphql's "from another module or realm" error,
  or an `instanceof` check on a GraphQL type is false, while the server itself runs.
- **Cause:** graphql ships no exports map, so Vite follows `module` to `index.mjs` while
  Node follows `main` to `index.js`: two copies that fail each other's checks.
- **Avoid it by:** keeping the `graphql` alias in the server project of
  `vitest.config.ts`.
- **Where:** `vitest.config.ts`

## Server tests on threads

- **Symptom:** `server/src/db/__tests__/client.test.ts` and
  `server/src/db/__tests__/postgres-version.test.ts` run into the server project's
  `testTimeout` on a busy machine, and the run is slower.
- **Cause:** each test file starts its own PGlite (WebAssembly); on threads they share
  one process.
- **Avoid it by:** keeping `pool: 'forks'` on the server project; only the app's jsdom
  project runs on threads.
- **Where:** `vitest.config.ts`

## Stories on a machine with no fonts

- **Symptom:** the stories run dies with "Browser connection was closed while running
  tests", at the same story every time (`app/src/routes/__root.stories.tsx`, after 3 of 14).
- **Cause:** the machine has no fontconfig or fonts, so Chromium aborts on its first font
  fallback. `DEBUG=pw:browser` shows `FATAL` at `SkFontMgr_FontConfigInterface`.
- **Avoid it by:** installing the browser with
  `npx playwright install --with-deps chromium`, which adds fontconfig and fonts.
- **Where:** `app/vitest.stories.config.ts`

## Type stripping refuses anything under node_modules

- **Symptom:** the server fails at boot with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`
  on a `shared/src/` file.
- **Cause:** `@mcp-router/shared` exports its `.ts` sources, and Node strips types only
  outside `node_modules`. The workspace link resolves to `shared/src/` unless
  `--preserve-symlinks` keeps the path inside `node_modules`.
- **Avoid it by:** never running the server with `--preserve-symlinks`, and keeping
  `shared/` a workspace that the image copies as sources (`COPY shared/src`).
- **Where:** `Dockerfile`, `shared/package.json`

## LAN discovery is silent in a container

- **Symptom:** a router in Docker never finds servers on the LAN, and other machines
  never see it, with no error.
- **Cause:** mDNS needs multicast, which Docker's default bridge network drops.
- **Avoid it by:** running the container with `network_mode: host` when testing
  discovery (and reaching Postgres on a published port).
- **Where:** `docker-compose.yml`, `server/src/discovery/`
