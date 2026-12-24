# Configuration

MCP Router is configured through a few environment variables and a database that it manages itself. Settings,
registries, installed servers and workspaces are rows in that database, edited from the web UI, `/graphql`
or the `/admin/mcp` MCP endpoint over it. There are no config files to edit.

- [Environment variables](#environment-variables)
- [Where config is stored](#where-config-is-stored)
- [What the config holds](#what-the-config-holds)
  - [Settings](#settings)
  - [Registries](#registries)
  - [Servers](#servers--one-row-per-installed-server)
  - [Workspaces](#workspaces--one-row-per-workspace-custom-aggregate)
- [Upgrading from the config files](#upgrading-from-the-config-files)
- [Backups](#backups)

## Environment variables

| Variable | Default | |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | dev secret | Signs UI sessions. Required in production (`NODE_ENV=production`, as in the image): boot refuses one that is unset, shorter than 32 characters or a published placeholder. `openssl rand -hex 32` |
| `SETUP_CODE` | made up at each start | The code the sign-in page's setup form asks for while the router has no account. At least 16 characters: `openssl rand -hex 16`. When unset, the router makes one up at each start and prints it in its log, on a line starting `[setup]`. Does nothing once an account exists |
| `OPEN_SETUP` | off | `true` lets anyone who can reach the router set it up, with no code, for 15 minutes after it starts. Boot refuses it when `PUBLIC_URL` is a public address (anything but localhost, a dotless name, an RFC 1918 or link-local address, `.lan`, `.local`, `.internal`, `.home.arpa`, ...). Does nothing once an account exists |
| `OIDC_ISSUER` | unset | Sign the UI in through this OpenID Connect provider. As its discovery document names it, trailing slash included. Set it with `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, or none of them. Can't be changed from the UI; providers paired there are offered beside it |
| `OIDC_CLIENT_ID` | unset | The router's client id at the provider |
| `OIDC_CLIENT_SECRET` | unset | The client secret. Required: a public client is not supported |
| `OIDC_CLIENT_AUTH` | `client_secret_basic` | How the secret is sent: `client_secret_basic` or `client_secret_post`. The provider must expect the same |
| `OIDC_NAME` | `SSO` | What the login page's button calls the provider |
| `TRUST_PROXY` | off | How far to believe `X-Forwarded-For`, as Express's `trust proxy` takes it: a hop count (`1`), `true`, or `loopback` / a subnet. Sign-in attempts are throttled per client address, so behind a reverse proxy set it, or every client shares the proxy's budget |
| `MCP_ROUTER_API_KEY` | unset | A key that manages the router with no one signed in, for ai-router or another service that runs it headless. Made on boot into an API key (named `MCP_ROUTER_API_KEY`) that manages servers, workspaces and registries, with no account behind it, so the router needs no setup first. It can't change settings, people or keys. The variable decides: a new value replaces the key, and unsetting it removes it; it can't be revoked in Settings. At least 32 characters (`openssl rand -hex 32`), and not the same as `MCP_ROUTER_TOKEN` |
| `MCP_ROUTER_TOKEN` | unset | The old router token. Imported on boot as an API key with this value (named `MCP_ROUTER_TOKEN`), so clients configured with it keep working. The placeholder `change-me` is refused. A revoked one comes back on the next boot while the variable is set |
| `PUBLIC_URL` | `http://localhost:<port>` | The router's address as your browser and a remote server's login reach it, e.g. `https://mcp.example.com`. The OIDC sign-in starts, returns and lands here (redirect URI `<PUBLIC_URL>/api/auth/sso/callback/oidc`), and a remote server's OAuth sign-in comes back to `<PUBLIC_URL>/oauth/callback`. Unset, sign-in uses localhost and a remote server's login the address the UI is open at. `OPEN_SETUP` and `openMcp` work only while it is a private address. Boot refuses one that is not an http(s) URL |
| `PORT` | `3000` | HTTP port. Wins over the stored `port` |
| `HOST` | all interfaces | Interface to bind. Wins over the stored `host`. `127.0.0.1` restricts it to localhost |
| `DATABASE_URL` | required | The `postgres://` (or `postgresql://`) URL of the Postgres that holds the config. Boot refuses to start, with a `[db]` message, when it is unset or anything else |
| `DB_CONNECT_TIMEOUT_MS` | `60000` | How long boot waits for Postgres to answer before giving up, retrying while it is still starting |
| `DATA_DIR` | `./data` (`/data` in the image) | Where installed server packages, caches and the old config files (imported on upgrade) live |
| `HTTP_KEEP_ALIVE_TIMEOUT_MS` | `75000` | How long an idle client connection stays open. `0` never closes one. See below |
| `HTTP_OUTBOUND_KEEP_ALIVE_TIMEOUT_MS` | `30000` | How long an idle connection to a remote MCP server stays open when that server sends no `Keep-Alive` timeout of its own |

Run from source, `npm start` and `npm run dev` also load a `.env` file from the repo root if there is one
(`cp .env.example .env`). Variables already set in your shell win over `.env`.

**Signing in.** A router with no account shows a setup form on its sign-in page: an email address and the setup
code. Whoever submits it gets the first account, which is the admin. The OIDC redirect URI to register with a
provider by hand is `<PUBLIC_URL>/api/auth/sso/callback/oidc` (the boot log prints it). Without `OIDC_ISSUER`, a
provider can be paired by pasting its setup URL on the login page of a router with no accounts yet (with the setup
code), or in Settings as the admin. Signing in through a provider on a router with no account also makes the first
account. A signed-in person can sign in on another device with a one-time link from **Settings → Sign-in**. When
nobody can sign in, `node server/src/recover.ts` prints a one-time sign-in link for the oldest admin.

**Keep-alive.** Connections are kept open between tool calls, which usually arrive further apart than
Node's defaults allow for:

- `HTTP_KEEP_ALIVE_TIMEOUT_MS`: Node's own default is 5 s. Behind a reverse proxy, keep it above the proxy's
  idle timeout (60 s for nginx and ALB, 90 s for Traefik). Otherwise the proxy can reuse a connection the
  router is closing and answer 502.
- `HTTP_OUTBOUND_KEEP_ALIVE_TIMEOUT_MS`: without it, the default would be 4 s, and every proxied call after a
  pause would pay a new TLS handshake.

## Where config is stored

The config lives in the Postgres that `DATABASE_URL` names. The compose files in this repo and in
[`deploy/`](../deploy/README.md) run a `postgres:18` beside the router, with its data in its own volume, and
start the router once Postgres is healthy. Any other Postgres 18 or later works too: point `DATABASE_URL` at it. For
`npm run dev`, `npm run db:up` starts one on `localhost:5433` (`docker-compose.dev.yml`).

Boot waits for Postgres to answer (up to `DB_CONNECT_TIMEOUT_MS`), retrying while it is still starting, and
creates the database when it is missing, and fails at once on a wrong password. A Postgres older than 18 is
refused before anything is changed. In production (`NODE_ENV=production`, as in the
image) TLS is required for a host the internet could reach; a private or local host (a compose service name,
`localhost`, an RFC 1918 or link-local address, a `.lan`, `.local`, `.internal` or `.home.arpa` name) is
connected to without it. A `sslmode` in the URL always wins, e.g. `?sslmode=disable` or `?sslmode=require`.

Migrations run on every boot, so an upgraded router brings its tables up to date by itself. The
router caches the config in memory and applies its own writes at once. If something else changes the tables
(a SQL client, another tool against the same Postgres), tell the router to re-read the database:

```bash
curl -X POST -H "Authorization: Bearer $MCP_ROUTER_API_KEY" -H 'Content-Type: application/json' \
  -d '{"query":"mutation { reloadConfig { reloaded serverCount } }"}' \
  http://localhost:3000/graphql
```

(or use the **Reload config** button on the Settings page).

## What the config holds

The shapes below are the shared zod schemas (`shared/src/config.ts`) that every stored row is validated
against, written as JSON: the form the API and GraphQL take, and the form the old config files had.

### Settings

One row. The Settings page and GraphQL's `updateSetting` change the timeouts and session limits,
`openMcp` and the network discovery options; only an admin's session may, never an API key. The rest (the port, the address,
the router's network name, the origins `/mcp` trusts) guards the router itself or needs a restart, so it is set where the
router is deployed: through the environment variables above, or by editing the `settings` table directly and
restarting.

```jsonc
{
  // HTTP port. The PORT env var wins over this.
  "port": 3000,
  // Deprecated, and not served by the API. The old router token: boot imports it as an API
  // key named "Imported router token", with the same value, then clears it.
  "authToken": null,
  // Deprecated and ignored (boot warns when it is false): auth is always on. To let MCP
  // clients in without a key, use openMcp below. A later release drops both columns.
  "authEnabled": true,
  // Interface to bind. The HOST env var wins. Omit to bind all interfaces
  // (needed for Docker/LAN); set "127.0.0.1" to restrict to localhost.
  "host": "127.0.0.1",
  // Extra browser Origins allowed to reach /mcp (DNS-rebinding protection).
  // Loopback origins are always allowed and native MCP clients send no Origin;
  // add browser-based clients (e.g. the MCP Inspector on a non-loopback host).
  "allowedOrigins": ["https://inspector.example.com"],
  // Default idle shutdown for stdio child processes, in milliseconds.
  // Per-server idleTimeoutMs overrides this.
  "idleTimeoutMs": 300000,
  // Idle lifetime of an MCP session before the router reclaims it (ms).
  // Sessions normally end on a client DELETE; this bounds abandoned ones.
  "sessionIdleTimeoutMs": 1800000,
  // Cap on live 2025-era MCP sessions per endpoint; a new one past it is refused with 503.
  "maxSessions": 1000,
  // How long a downstream connect (spawn + MCP initialize) may take before the
  // router gives up on it, in milliseconds. Bounds a server that starts and then
  // never speaks. Generous by default because a first `uvx`/`npx` spawn may
  // download the package before it says anything. Takes effect on the next
  // connect after a reload; a running child is not bounced for it.
  "connectTimeoutMs": 60000,
  // How long one proxied tools/call may run before the router gives up on it,
  // in milliseconds. Per-server callTimeoutMs overrides this. Long by default:
  // the client's own timeout and its cancellation both reach the server.
  "callTimeoutMs": 600000,
  // Open the proxied /mcp endpoints to MCP clients without a key ("Open /mcp without a
  // key" in Settings → General). Off by default. Refused at a public address (PUBLIC_URL), and it closes
  // by itself when the router moves to one. /graphql and /admin/mcp always need a credential.
  "openMcp": false,
  // This router's name on the network, in its mDNS instance names.
  // Written from the hostname on first run, then kept.
  "instanceId": "nas",
  // Announce each of the router's MCP endpoints on the local network over mDNS (_mcp._tcp). Off by default.
  "lanAdvertise": false,
  // Look for MCP servers on the local network and offer them on the Servers page.
  "lanDiscovery": true,
  // Found servers you dismissed, by discovery key; "Offer again" in Settings removes one.
  "lanDismissed": []
}
```

### Registries

Managed from the **Registries** page, or GraphQL's `createRegistry` and `deleteRegistry`.

```jsonc
[
  // Any MCP-registry-API-compatible service (GET {url}/v0/servers).
  // Seeded with the official registry on first run.
  { "name": "official", "url": "https://registry.modelcontextprotocol.io" }
]
```

### Servers — one row per installed server

The server name doubles as the route segment (`/mcp/<name>`) and the install directory
(`data/servers/<name>`). Names must match `^[a-z0-9][a-z0-9._-]*$` (max 64 chars).

A local stdio server installed from a registry:

```jsonc
{
  "name": "github",
  "displayName": "GitHub",                 // optional, UI only
  "description": "GitHub MCP server",      // optional
  "enabled": true,                          // disabled servers 404 and are
                                            // excluded from the aggregate
  "source": {
    "type": "registry",                     // "registry" | "npm" | "remote"
    "registry": "official",                 // name of a configured registry
    "serverName": "io.github.github/github-mcp-server",
    "version": "1.2.3"                      // optional, defaults to latest
  },
  "transport": {
    "type": "stdio",
    "command": "node",                      // executable or absolute bin path
    "args": ["/data/servers/github/node_modules/.bin/github-mcp-server"],
    "cwd": "/data/servers/github"           // optional
  },
  // Env vars passed to the child process. Values are PLAINTEXT — see
  // Security notes in the README.
  "env": {
    "GITHUB_TOKEN": "ghp_..."
  },
  // UI hints for known env vars (sourced from the registry); keys are var names.
  "envMeta": {
    "GITHUB_TOKEN": {
      "description": "GitHub personal access token",
      "isRequired": true,
      "isSecret": true
      // also supported: "default", "placeholder", "choices"
    }
  },
  // Optional override of the global stdio idle shutdown (ms).
  "idleTimeoutMs": 600000,
  // Optional override of the global proxied tools/call timeout (ms).
  "callTimeoutMs": 1800000,
  // Tell the server who made each request, in its _meta. On by default; see
  // "Who is calling" in docs/api.md.
  "forwardCaller": true,
  // The client request headers sent along, in lower case. These two are the default; [] sends none.
  // authorization, x-api-key, cookie and proxy-authorization are refused.
  "forwardHeaders": ["x-agent-id", "x-run-id"]
}
```

A server installed directly from npm uses
`"source": { "type": "npm", "package": "@scope/pkg", "version": "1.0.0" }`
(version optional) with the same stdio transport shape.

A remote server that is merely proxied (nothing installed):

```jsonc
{
  "name": "some-remote",
  "enabled": true,
  "source": { "type": "remote" },
  "transport": {
    "type": "streamable-http",
    "url": "https://mcp.example.com/mcp",
    // Extra headers sent to the remote server, e.g. its own auth:
    "headers": { "Authorization": "Bearer <remote-token>" }
  }
}
```

### Workspaces — one row per workspace (custom aggregate)

A **workspace** exposes a chosen subset of servers as its own aggregate at `/mcp/w/<slug>`. The `slug` is
derived from the name. Each member may override the base server's `env`, `args`, `headers`, `url`,
`forwardCaller` or `forwardHeaders` for that workspace only. Each member runs as an isolated downstream instance, so a
workspace can run a server that's globally disabled, and its overrides never touch the base server.

```jsonc
{
  "name": "Coding assistant",
  "slug": "coding-assistant",               // auto-derived from the name
  "enabled": true,                          // false → /mcp/w/<slug> returns 404
  "description": "GitHub + local files for a code client.",  // optional
  "members": {
    "github": { "enabled": true },
    "filesystem": {
      "enabled": true,
      "args": ["/data/servers/filesystem", "/srv/repo"],  // replaces base args
      "env": { "READ_ONLY": "1" },                         // merged over base env
      "forwardHeaders": ["x-tenant"]                       // replaces the base list; [] sends none
    }
  }
}
```

A member's effective enabled state is `workspace.enabled && member.enabled`. The base server's own `enabled`
flag is ignored inside a workspace. Members are stored as `workspace_members` rows, so a member must name an
installed server, and deleting a server removes it from every workspace. Manage workspaces from the
**Workspaces** page in the web UI, or GraphQL's `saveWorkspace` and `deleteWorkspace`.

## Upgrading from the config files

Routers before the database (2.x) kept their config as JSON files under `DATA_DIR/config`: `settings.json`,
`registries.json`, `servers/<name>.json` and `workspaces/<slug>.json`. A newer router needs a Postgres: add
the `postgres` service from [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) beside it, or use one
you already run, and set `DATABASE_URL`. Keep the same data folder mounted at `/data`. On the first boot of the
newer router, while the database is still empty, it imports them all in one transaction and renames each imported file
`*.imported`, so they are kept but never read again. After that the database is the only source of truth, and
the files are not read again.

- An invalid `settings.json` or `registries.json` stops the import and nothing is stored: fix the file and
  restart. An invalid server or workspace file is logged and left in place, not renamed, and the rest is
  imported; add that one again from the UI.
- Keys the tables have no column for are dropped, and the log names the files that had them.
- The image now runs as uid 1000 (the `node` user) rather than root. A data folder an older image wrote to is
  owned by root, so hand it over before starting the new one:

  ```bash
  sudo chown -R 1000:1000 data
  ```

## Backups

Back up the database with `pg_dump` (beside the compose stack:
`docker compose exec postgres pg_dump -U mcp_router mcp_router > backup.sql`). The data folder holds
installed packages and caches; copy `DATA_DIR/servers` too for the installed npm packages.
Secrets are stored in plaintext, so keep backups as private as the router itself.
