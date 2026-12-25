# MCP Router

One endpoint for every MCP server. MCP Router installs
[Model Context Protocol](https://modelcontextprotocol.io) servers from npm or PyPI. It runs them for you,
or proxies remote ones, and serves every one of them over streamable HTTP:

- **Per-server routes:** each installed server at `http://host:3000/mcp/<name>`
- **One aggregate endpoint:** `http://host:3000/mcp` merges all enabled servers, with tool names namespaced as
  `<server>__<tool>` (resources, resource templates and prompts likewise)
- **Workspaces:** a chosen subset of servers at its own `http://host:3000/mcp/w/<slug>`, with optional
  per-workspace `env`/`args`/`headers` overrides, so each client gets exactly the tools it needs

Point your MCP clients at the router instead of configuring every server in every client. Manage it all from
the built-in web UI.

![The Servers page](site/src/assets/screenshots/servers.png)

## Quickstart

The router keeps its config in Postgres, so it runs beside one. Make the data folder, owned by uid 1000
(the container's `node` user), and save this as `docker-compose.yml` beside it:

```bash
mkdir data && sudo chown 1000:1000 data
```

```yaml
services:
  mcp-router:
    image: vantreeseba/mcp-router:latest
    depends_on:
      postgres: { condition: service_healthy }
    ports:
      - '3000:3000'
    volumes:
      - ./data:/data
    environment:
      DATABASE_URL: postgres://mcp_router:pg-change-me@postgres:5432/mcp_router
      BETTER_AUTH_SECRET: change-me # replace with a long random value: openssl rand -hex 32
    restart: unless-stopped
  postgres:
    image: postgres:18-alpine
    environment:
      POSTGRES_USER: mcp_router
      POSTGRES_PASSWORD: pg-change-me # and in DATABASE_URL above
      POSTGRES_DB: mcp_router
    volumes:
      - pgdata:/var/lib/postgresql
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U mcp_router -d mcp_router']
      interval: 5s
      timeout: 5s
      retries: 10
    restart: unless-stopped
volumes:
  pgdata:
```

```bash
docker compose up -d
```

Open http://localhost:3000 and set the router up: give your email address and the setup code (`SETUP_CODE`, or
the code from the log's `[setup]` line when it is unset). That makes you the admin. You can also sign in through
your OIDC provider (see [Authentication](#authentication)). Install a server from the
**Browse** page, make an API key under **Settings → API keys**, and
[connect your client](#connecting-mcp-clients) with it.

The config (settings, servers, workspaces, secrets) lives in Postgres. Installed server packages and caches
live in `./data`, which must stay writable by uid 1000: a folder an older image wrote to (they ran as root)
needs `sudo chown -R 1000:1000 data`. The router refuses to start without a `postgres://` `DATABASE_URL`, and
without a strong `BETTER_AUTH_SECRET` (at least 32 characters, not a published placeholder).

Or without compose, against a Postgres you already run:

```bash
docker run -d -p 3000:3000 -v ./data:/data \
  -e DATABASE_URL=postgres://mcp_router:secret@192.168.1.20:5432/mcp_router \
  -e BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  -e SETUP_CODE="$(openssl rand -hex 16)" \
  vantreeseba/mcp-router:latest
```

The image is on [Docker Hub](https://hub.docker.com/r/vantreeseba/mcp-router) and as
`ghcr.io/cubicecho/mcp-router`, for `linux/amd64` and `linux/arm64`. It is tagged `latest` and with each
release's version.

Both registries also carry `headless-latest` and `headless-<version>` tags: the same server without the
web UI (built with `docker build --target headless`). It still serves `/healthz`, `/mcp*`, `/graphql` and
`/admin/mcp`, so it can be configured through the API and by agents; every other path answers 404. To manage
it with no one signing in, set `MCP_ROUTER_API_KEY` (see **Running headless** under
[Authentication](#authentication)).

### Other ways to install

Ready-made files are in [`deploy/`](deploy/README.md):

- **Portainer** and **Dockhand:** an app-template catalog with the router as a stack or a single container
- **QNAP Container Station:** a compose file to paste in as an Application, and a custom App Template
- **A fuller compose file**, with the port, data folder, database password and image tag set from `.env`

### Upgrading from Postgres 17

The router needs Postgres 18 or later, and refuses to start on an older one before it changes anything. 18 can't read
17's files, and its image mounts the volume at `/var/lib/postgresql`. So upgrade the volume **before** starting the
new compose file, and keep the volume's name (`docker volume ls`; the one below is the repo's compose file's):

```bash
docker compose down
# The way back: a copy of the volume.
docker run --rm -v mcp-router_mcp_router_pgdata:/from -v mcp-router_pgdata_17:/to alpine cp -a /from/. /to/
docker run --rm -e PGAUTO_ONESHOT=yes -e POSTGRES_USER=mcp_router \
  -v mcp-router_mcp_router_pgdata:/var/lib/postgresql pgautoupgrade/pgautoupgrade:18-alpine
docker compose up -d --wait
```

For a folder instead of a volume (QNAP), put its path in place of the volume's name. If the upgrade fails, don't start
18, since the half-made folder looks like an empty database: put the copy back. A Postgres you run elsewhere has to be
18 or later too. The development database can be started empty: `docker compose -f docker-compose.dev.yml down -v`,
which deletes its data.

### Upgrading from 8.0: servers are told who is calling

- **Every server is now told who makes each request**, third-party remotes included: the API key's id and name, the id
  of the person who owns it, the workspace's slug, a trace id, and the client's `x-agent-id` and `x-run-id` headers. The
  key itself is never sent. See [Who is calling](docs/api.md#who-is-calling).
- **To stop it for a server,** edit the server and turn off **Tell the server who is calling**.

### Upgrading from 3.x: roles

- **Only an admin manages the router**: servers, workspaces, settings, providers and people. The first
  person to sign in is the admin, and makes others admins in **Settings → People**. Everyone else uses what is there:
  they see servers without their commands, env or headers, call their tools, and keep keys of their own.
- **A key no longer manages servers.** An agent that installs or edits them through `/admin/mcp` needs a new key, made
  by an admin with **Can manage servers** on. That includes keys imported from the old router token. The proxied `/mcp`
  endpoints take any key, as before.
- The scope counts only while the key's owner is an admin.

### Upgrading from 3.x: setup and recovery

- **`SECURE_LOCAL_NET` and `I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC` do nothing.** Boot warns while they are set.
- **The old local admin account is retired and signed out** on the first 4.0 boot. If it was the only account it
  becomes the owner (address `owner@mcp-router.invalid`, still an admin): sign in with a link from the
  [recovery command](#authentication), then set a real address in **Settings → Sign-in**. Otherwise it becomes a
  plain user, and if nobody else is an admin, the first person who signed in through a provider becomes one.
- **Keyless MCP clients stop working** until an admin turns on **Open /mcp without a key** in **Settings →
  General**, or they get API keys.
- **Keys made by the local admin keep working.**

### Upgrading from 3.x: OIDC sign-in

- **Register the new redirect URI** when you set `OIDC_ISSUER`: `<PUBLIC_URL>/api/auth/sso/callback/oidc` (it was
  `/api/auth/callback/oidc`). Until then the provider refuses the sign-in. Boot prints it.
- **`OIDC_CLIENT_SECRET` is required** with `OIDC_ISSUER`. Make a public client a confidential one at the provider.
- **`OIDC_ISSUER` is used as written.** Give it the trailing slash if the provider's discovery document has one.
- **A paired provider moves by itself** on the first boot of a 4.x to 6.x router: it updates its client at the
  provider. If the provider can't be reached, the next boot tries again. If it refuses, the boot log says so and it
  has to be paired again. **7.0 no longer moves it:** upgrade a 3.x router to 6.x first and let it boot once, or pair
  the provider again after.

### Upgrading from 2.x

- **The router now needs a Postgres.** Add one beside it (the `postgres` service in the
  [quickstart](#quickstart) or [`deploy/docker-compose.yml`](deploy/docker-compose.yml)) or use one you
  already run, and set `DATABASE_URL` to it. Without a `postgres://` `DATABASE_URL` the router refuses to
  start.
- **Config moves into that database.** On its first boot against an empty database the new router imports
  the old config files under `DATA_DIR/config` automatically and renames them `*.imported`. Nothing else
  needs doing by hand: keep the same `/data` mount so it finds them.
- **Config is no longer hand-editable.** Manage it from the web UI or `/graphql`; there is no file
  watcher. See [docs/configuration.md](docs/configuration.md#upgrading-from-the-config-files).
- **The data folder must be writable by uid 1000.** The image no longer runs as root, so give a folder an older
  image wrote to to its `node` user: `sudo chown -R 1000:1000 data`.

### Upgrading from the router token

The single bearer token is replaced by a sign-in for the UI and API keys for MCP clients and agents.

- **Your token keeps working.** On boot the router imports the token it kept in its settings as an API key
  with the same value, named "Imported router token", and clears the stored copy. `MCP_ROUTER_TOKEN`, when set,
  is imported the same way (named "MCP_ROUTER_TOKEN"). MCP clients configured with either need no change.
  Revoke them from **Settings → API keys** once your clients use keys of their own. A revoked
  `MCP_ROUTER_TOKEN` key comes back on the next boot while the variable is still set, so unset it first.
- **Set `BETTER_AUTH_SECRET`.** The image runs with `NODE_ENV=production`, where the router refuses to start
  without a strong secret: `openssl rand -hex 32`.
- **Sign in to the UI** through an OIDC provider, or set the router up with its setup code. The UI no longer
  asks for the token. For OIDC, set `PUBLIC_URL` to the address your
  browser uses.
- **`/graphql` and `/admin/mcp` take a session or an API key.** `/mcp` opens without a key only when an admin
  turns on **Open /mcp without a key** in Settings.
- **`authEnabled: false` is ignored**, with a warning at boot.

## Authentication

**People sign in to the UI**, and their sessions live in Postgres, so a restart signs nobody out.

**Setting up a new router.** While the router has no account, its sign-in page shows a setup form: an email
address (asked twice) and a setup code. Whoever submits it gets the first account, which is the admin. The code is
`SETUP_CODE` (16 characters or more: `openssl rand -hex 16`). When it is unset, the router makes one up at each
start and prints it in its log, on a line starting `[setup]`. `OPEN_SETUP=true` instead lets anyone who can reach
the router set it up for 15 minutes after it starts, with no code; boot refuses it when `PUBLIC_URL` is a public
address. Both do nothing once an account exists. A provider can also be paired from the sign-in page before setup,
with the code, and signing in through a provider on a router with no account also makes the first account.

After setup, people sign in two ways:

- **An OIDC provider** (heautou, Keycloak, Authentik, ...). Either set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and
  `OIDC_CLIENT_SECRET` (plus `OIDC_CLIENT_AUTH`, and `OIDC_NAME` for the button), or leave
  them unset and paste a setup URL from your provider on the login page (on a new router, with the setup code) or in Settings (as
  the admin): the router registers itself with the provider by Dynamic Client Registration. Several can be
  used side by side, and the environment's can't be changed from the UI. Its redirect URI is `<PUBLIC_URL>/api/auth/sso/callback/oidc`, so set
  `PUBLIC_URL` to the address your browser uses. On a router with no account, the first person to
  sign in this way becomes the admin, the only one who may pair or disconnect the provider afterwards.
- **A sign-in link.** On a device where you are signed in, **Settings → Sign-in → Your account → Make a sign-in
  link** gives a link (`<router>/auth/link#token=...`) that signs whoever opens it in as you, once, within 15
  minutes. Use it to sign in on another device. The same card changes your address while nothing has verified it.

**Removing someone.** Remove them at the provider first, then delete their account in **Settings → People**. The router
asks a provider about a person only when they sign in, so removing them there does not end their sessions or API keys
here, and deleting only the account here lets them sign in again and get a new one. Deleting an account ends its
sessions and deletes its API keys at once. The last admin can't be deleted.

**Recovery.** `node server/src/recover.ts` (in Docker: `docker compose exec mcp-router node server/src/recover.ts`)
prints a one-time sign-in link for the oldest admin. It makes no account. Whoever can run it can already read the
database.

Sessions are signed with `BETTER_AUTH_SECRET`, which production requires (at least 32 characters:
`openssl rand -hex 32`). Sign-in attempts are throttled per client address; behind a reverse proxy set
`TRUST_PROXY` (for example `1`) so the router sees the real address.

**Machines use API keys.** Make one under **Settings → API keys**; it is shown once, and only its hash is kept.
Send it as `Authorization: Bearer <api-key>` or `x-api-key: <api-key>`. The proxied MCP endpoints (`/mcp`,
`/mcp/<name>`, `/mcp/w/<slug>`) take a key and nothing else (a UI session never opens them). An admin can open
them without a key with **Settings → General → Open /mcp without a key**. It is off by default, and only takes
effect while the router's address (`PUBLIC_URL`, or localhost) is a private one: turning it on at a public address
is refused, and a router moved to a public address closes it by itself. A client that still sends its key is known by
it. `/graphql` and `/admin/mcp` always need a
session or a key. On `/graphql` and
`/admin/mcp` a key is an agent: it reads and uses what is there, and manages
servers and workspaces only when an admin made it with that scope.

**Running headless.** To have another service, such as ai-router, manage the router without anyone opening its UI,
set `MCP_ROUTER_API_KEY` to a random value (`openssl rand -hex 32`, at least 32 characters) and give the same value
to the other service. On every start the router makes it an API key that manages servers and workspaces,
with no account behind it: nobody has to set the router up first. It can't change settings, people or keys. Change
the variable and the old value stops working at the next start; unset it and the key is removed. It is listed under
**Settings → API keys** as `MCP_ROUTER_API_KEY` and can't be revoked there. People can still set the router up and
make keys of their own beside it.

## Connecting MCP clients

All MCP endpoints speak streamable HTTP and require an API key (see [Authentication](#authentication)).

**Claude Code**, the aggregate endpoint (every enabled server, tools named `<server>__<tool>`):

```bash
claude mcp add --transport http router http://localhost:3000/mcp \
  --header "Authorization: Bearer <api-key>"
```

Or a single server, without the prefix:

```bash
claude mcp add --transport http github http://localhost:3000/mcp/github \
  --header "Authorization: Bearer <api-key>"
```

Or a workspace, which holds just the servers that client should see:

```bash
claude mcp add --transport http coding http://localhost:3000/mcp/w/coding-assistant \
  --header "Authorization: Bearer <api-key>"
```

**Other clients:** any client that supports streamable HTTP works. The usual JSON config shape:

```json
{
  "mcpServers": {
    "router": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <api-key>"
      }
    }
  }
}
```

Swap the URL for `http://localhost:3000/mcp/<name>` to expose just one server, or
`http://localhost:3000/mcp/w/<slug>` for a workspace.

**Instructions come through.** A server that ships `instructions` in its initialize result has them handed to
your client verbatim on `/mcp/<name>`. The aggregates combine what their members have said into one document,
each under a `## <server>` heading, with a note up front that every name is `<server>__`-prefixed. An
aggregate never starts a server just to read its instructions. A member that hasn't run yet in this router
process contributes nothing until it does, so reconnect after it wakes to pick them up.

## What it does

- stdio servers start on the first request, stay warm, and shut down after an idle timeout (default 5
  minutes, per-server override)
- Full MCP passthrough: tools, resources, resource templates, prompts, completions, logging and resource
  subscriptions, served to clients on both protocol eras (2026-07-28 and 2025). A 2025 client gets a stateful
  session: downstream `list_changed`, resource-update and log notifications are relayed over it, and a dropped
  SSE stream resumes without a gap via `Last-Event-ID`. A 2026-07-28 client is stateless: it hears
  `list_changed`, and a call's progress and logs on that call's own response. A server's elicitation is put to
  the 2025 session whose call asked for it, and declined for a 2026-07-28 call. Sampling and roots are not
  proxied yet
- Servers are told who is calling: each proxied request names the API key, its owner and the workspace, and carries the
  client's trace. See [Who is calling](docs/api.md#who-is-calling)
- A sign-in (OIDC, or an account set up with a setup code) for the UI, and API keys for MCP clients and agents
- Config lives in Postgres (`DATABASE_URL`), migrated on every boot. A router upgraded from the file-based
  config imports `DATA_DIR/config` on its first boot and renames the files `*.imported`

### Workspaces

A workspace is a custom aggregate: pick servers on the **Workspaces** page and the workspace serves just
those at `/mcp/w/<slug>`. Each member can override the server's `env`, `args`, `headers` or URL, and what
it is told of its callers, for that workspace only. Members run as separate instances, so a workspace can run a server that is turned off globally, and its
overrides never touch the base server.

### Remote servers that need a login

Some remote MCP servers (Home Assistant's, and most hosted ones) don't take an API key. They ask the client to
sign in with OAuth instead, the way `codex mcp add homeassistant --url …` opens a browser login. MCP Router
does the same:

1. **Add server → HTTP (streamable)**, with the server's URL, e.g. `http://homeassistant.local:8123/api/mcp`.
   No headers needed.
2. If the server asks for a login, the dialog moves on to **Sign in**. Click it and log in in the window that
   opens. The window closes itself and the server shows as running. You can also sign in later from the
   server's page or its row in the list (it shows **needs sign-in**).

MCP Router keeps the tokens in its database (like other secrets, plaintext, never sent to
the web UI) and refreshes them on its own. **Sign out** on the server's page forgets them.

The login sends your browser back to `<router>/oauth/callback`. Servers that identify clients by URL (Home
Assistant does) fetch `<router>/oauth/client-metadata.json`. Both are served without a credential. The
server must be able to reach that address, so set `PUBLIC_URL` when
the router is reached by a different name than the one in your browser. Home Assistant's login also checks
that the URL you use for it matches its configured Internal or External URL.

For a server whose login only accepts a client registered in advance, open **OAuth client (optional)** in the
add or edit dialog and enter its client ID and secret.

### Network discovery

With **Look for servers on the network** on (the default), the router watches for MCP servers other machines
announce over mDNS, such as [mcp-skills-manager](https://github.com/cubicecho/mcp-skills-manager) with its
advertising on. The router asks each one what it is (MCP's `server/discover`, or `initialize` on an older server),
and shows it on the Servers page under **Found on your network**:

- **Add** opens a dialog for its local name and any token it needs, and adds it as a remote server. A server that
  wants credentials before it says what it is shows under the name it is announced with.
- **Dismiss** hides it until you offer it again from Settings.

Nothing is added without you. Other routers' endpoints are never offered, so two routers can't add each other
in a loop. A server added this way remembers where it came from, and when it shows up at a new address the
router points the config there.

**Announce this router** (off by default) announces each of the router's MCP endpoints as its own mDNS service:
the aggregate as `MCP Router on <instanceId>`, a server as `MCP Router on <instanceId>: <server>` and a workspace as
`MCP Router on <instanceId>: w/<slug>`, each saying it needs an API key. The router serves no AI Catalog or Server
Cards; [docs/api.md](https://github.com/cubicecho/mcp-router/blob/main/docs/api.md#discovery) has the details.
mDNS needs multicast, which Docker's default bridge network drops. In a container, use `network_mode: host`
for discovery to work in either direction. All of this comes from
[`@cubicecho/mcp-discovery`](https://github.com/cubicecho/mcp-discovery).

## Configuration

The main environment variables:

| Variable | |
| --- | --- |
| `BETTER_AUTH_SECRET` | Signs sessions. Required in production: `openssl rand -hex 32` |
| `SETUP_CODE` | The code that sets up the first account (16+ characters). Unset, one is made up and logged at each start |
| `OPEN_SETUP` | `true` lets anyone who can reach the router set it up, with no code, for 15 minutes after it starts |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | Sign in through this OIDC provider (or pair one from the login page) |
| `TRUST_PROXY` | How many proxies to believe `X-Forwarded-For` from, for the sign-in throttle |
| `MCP_ROUTER_API_KEY` | Optional. An API key that manages servers and workspaces with no one signed in, for ai-router and other services. 32+ characters: `openssl rand -hex 32` |
| `MCP_ROUTER_TOKEN` | Optional. Imported on boot as an API key with this value |
| `PORT` / `HOST` | Where to listen (default `3000` on all interfaces) |
| `DATABASE_URL` | Required. The `postgres://` (or `postgresql://`) URL of the router's Postgres |
| `DATA_DIR` | Where installed server packages and caches live (`/data` in the image) |

Everything else (`DB_CONNECT_TIMEOUT_MS`, the keep-alive timeouts, what the settings, servers and workspaces
hold, upgrading and backups) is in [docs/configuration.md](docs/configuration.md). The GraphQL management API and the MCP
endpoints are in [docs/api.md](docs/api.md).

## Security notes

- **Secrets are stored in plaintext** in the database: `env` values, remote-transport headers, OAuth
  tokens and client secrets, and the OIDC pairing's client secret. API keys and sessions are stored as hashes or
  random tokens. Anyone who can read the Postgres database, its volume or
  a dump of it can read them. Protect it accordingly and keep backups equally private.
- **An API key is a password.** It opens every MCP endpoint, and the management API short of keys, sessions,
  sign-in setup and settings. Give each client its own and revoke one that leaks. **Open /mcp without a key**
  makes the network the credential for `/mcp`, so it only works at a private address. The `/mcp` Origin guard
  applies either way, so a malicious web page can't reach the endpoints through DNS rebinding.
- **Do not expose the router directly to the internet.** It speaks plain HTTP, so keys and sessions would
  travel in cleartext. Put it behind a TLS-terminating reverse proxy (Caddy, nginx, Traefik) if it must be
  reachable remotely, and otherwise bind it to localhost or a private network.
- **Servers learn who is calling.** Each one gets the id and name of the API key, its owner's id, the workspace and the
  client headers on its list, never the key. Turn off **Tell the server who is calling** for a remote server that
  should not have them.
- Installed servers run as child processes of the router with the env vars you configure. Installing a
  server means running its code with access to those secrets. Install packages you trust.
- **The Activity tab keeps recent request and response bodies in memory.** For debugging, the router keeps
  the newest 200 proxied calls per server, including tool arguments and results, which may contain sensitive
  data. They are bounded, never written to disk, cleared when the server is removed or the process exits, and
  clearable from the UI. Anyone with an API key or a session can read them through GraphQL's `serverActivity`.

## Limitations

- **The image runs npm and PyPI servers.** It ships Node (npm, npx) and `uv`/`uvx`. `uv` fetches its own
  Python on first use and keeps it under `/data/uv`. Servers that need anything else (a Go or Rust binary,
  Deno, Docker) need an image extended with that runtime, e.g.:

  ```dockerfile
  FROM vantreeseba/mcp-router:latest
  RUN apt-get update && apt-get install -y --no-install-recommends <your-runtime> \
      && rm -rf /var/lib/apt/lists/*
  ```

  then set the server's `transport.command` accordingly.
- Installing at runtime needs outbound network access from the container to the npm registry and PyPI.

---

## Development

npm-workspaces monorepo: `shared/` (zod schemas, the contract), `server/` (Express 5 + `@cubicecho/mcp-host`), `app/`
(React 19 + Vite + shadcn/ui). See [AGENTS.md](AGENTS.md) for conventions and [SPECS.md](SPECS.md) for the
full design and work list.

### Run from source

Requires Node >= 26 (the server runs its TypeScript sources directly).

```bash
npm install
npm run db:up    # a Postgres for development, on localhost:5433 (docker-compose.dev.yml)
npm run build
DATABASE_URL=postgres://mcp_router:mcp_router@localhost:5433/mcp_router \
  BETTER_AUTH_SECRET="$(openssl rand -hex 32)" OPEN_SETUP=true npm start
```

The server listens on port 3000 and serves the built web UI, with its config in that Postgres and installed
packages in `./data`. `npm start` and `npm run dev` also read a `.env` from the repo root
(`cp .env.example .env`), which is the easier place for `DATABASE_URL`. Tests need no Postgres: they run on
an in-memory PGlite.

To build and run the image from your checkout instead, `docker compose up -d --build` uses the root
[`docker-compose.yml`](docker-compose.yml).

### Commands

```bash
npm run dev      # server (watch, :3001) + Vite dev server (:3000)
npm run check    # biome + tsc for all packages
npm test         # vitest: server, app, then the stories in Chromium
npm run test:coverage   # the same run, with coverage per file (HTML report in coverage/)
npm run build    # the web UI (the server has no build step)
```
