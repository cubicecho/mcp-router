# Domain model

What MCP Router is made of: its concepts, who may change them, and what always holds.
This file lives at `_agents/domain-model.md` and describes the code **as it is on this
branch**. A proposed change is written in here by the commit that makes it true, not
before. The one exception is an approved rename: the glossary uses the new word at
once and says, after `Owner:`, what the code still calls it and which item renames it.
Use these terms, and only these, in code, tests, docs and reviews.

Code is named as a path from the repo root or as `path::Symbol`, never by a bare name,
so tools can follow each reference to the code (the `coding-standards` skill,
"Rules for all of them").

## Purpose

One endpoint for every MCP server. Goals, users and non-goals are in
[vision.md](vision.md); where the code is, in [map.md](map.md).

## Flow

```mermaid
flowchart LR
  client[MCP client] -->|streamable HTTP, API key| endpoint[Endpoint]
  endpoint --> gateway[Gateway]
  gateway -->|stdio child or HTTP| downstream[Downstream MCP server]
  person[Admin or user] -->|session| graphql[GraphQL]
  agent[Agent] -->|API key| graphql
  graphql --> store[ConfigStore]
  store --> db[(Postgres)]
  store -. change .-> reconcile[Reconcile]
  reconcile --> gateway
```

- An MCP client calls tools, reads resources and prompts through an endpoint; the
  endpoint reaches a server through the gateway's instance for it — a lazily-spawned
  stdio child or a dialed remote connection.
- An admin, a user or an agent manages through GraphQL with a session or a key;
  `/admin/mcp` offers the same management as MCP tools.
- Every configuration change flows through the `ConfigStore`; its `change` event
  drives the reconcile that brings the gateway's instances in line with the config.

## Actors

Who can change things, and through what.

| Actor | Is | Reaches the system through | May change |
|---|---|---|---|
| Admin | the first account, then accounts others make admins; a signed-in person with role `admin` | the web UI (a better-auth session over GraphQL) | everything: settings, people, keys, providers, servers, workspaces |
| User | a signed-in person who is not an admin | the web UI (session) | their own keys and sign-in details; reads servers with their credentials masked |
| Agent | an API key, optionally with the `manage-servers` scope while its owner is an admin | `Authorization: Bearer` or `x-api-key` on `/graphql`, `/admin/mcp`, `/mcp*` | reads and uses; manages servers and workspaces only with the scope |
| MCP client | any streamable-HTTP client — with a key, or without one while `openMcp` is on at a private address, where a key it sends still names it | `/mcp`, `/mcp/<name>`, `/mcp/w/<slug>` | nothing persisted: calls, reads, subscriptions |
| The router itself | the key `MCP_ROUTER_API_KEY` sets, owned by `router` with the manage scope | `/graphql`, `/admin/mcp` | manages servers and workspaces with no account behind it; never settings, people or keys |
| OIDC provider | an identity provider outside the router (the environment's, or one paired by Dynamic Client Registration) | the sign-in callback | its own `sso_providers` row; pairing and disconnecting are the admin's |
| Downstream servers | the installed and proxied MCP servers | the connections the gateway dials | their own runtime state: `status`, `lastError`, tool listings |
| The LAN | mDNS announcements from other machines | LAN discovery | nothing until an admin adds a found server |

## Lifecycles

One per concept whose state changes over time. The runtime states are
`shared/src/api.ts::ServerRuntimeState`.

### Server (runtime)

```mermaid
stateDiagram-v2
  [*] --> stopped
  stopped --> starting: the first request wakes it
  starting --> running: the handshake is done
  starting --> needsAuth: a remote server answers 401 and asks for a login
  starting --> error: spawn or connect fails
  running --> stopped: the idle timeout reaps a stdio child
  running --> needsAuth: a remote server's login lapses
  needsAuth --> starting: the sign-in stores tokens, and the next request dials
  error --> starting: the next request, after the crash backoff
```

`needsAuth` is the state `needs-auth` (Mermaid state names take no hyphen).

A server wakes on the first request that needs it — any caller through its endpoint —
and a stdio child is reaped after the idle timeout (default 5 minutes, per-server
override); a remote connection is never reaped, because holding one open costs nothing.
A failed connect lands in `error` with the child's stderr as `lastError`, and the crash
backoff keeps a crash-looping server from being redialled on every request.

### Remote OAuth sign-in

```mermaid
stateDiagram-v2
  [*] --> signedOut: no tokens in the server's row
  signedOut --> signInStarted: startServerOAuth, by a canManage caller
  signInStarted --> signedIn: the public callback stores the tokens
  signedIn --> signedIn: the SDK refreshes the tokens on a 401
  signedIn --> signedOut: signOutServerOAuth, or the URL moves to another origin
```

While signed out, a remote server that asks for a login serves `needs-auth` instead of
starting a login of its own. The sign-in is the router acting as the OAuth client: the
browser only carries the redirect, and the single-use `state` is the callback's only
credential. Storing the tokens drops every connection of the server, so the next use
dials with them. Owner: `server/src/oauth/service.ts::OAuthService`.

### Setup

```mermaid
stateDiagram-v2
  [*] --> noAccount
  noAccount --> adminExists: the setup form with the code, or the first provider sign-in
  adminExists --> adminExists: the form and the code do nothing any more
```

Whoever submits the setup form while the router has no account gets the first account,
which is the admin. The code is `SETUP_CODE`, or one the router makes up at each start
and logs on a `[setup]` line; `OPEN_SETUP=true` drops it for 15 minutes, and boot
refuses that at a public address. Owner: server-kit's setup gate, wired in
`server/src/index.ts`.

### API key

```mermaid
stateDiagram-v2
  [*] --> made: created from a session (shown once), or imported at boot
  made --> used: presented as Bearer or x-api-key
  made --> revoked: revoked in Settings, or its owner's account is deleted
  used --> revoked: revoked in Settings, or its owner's account is deleted
  revoked --> [*]
```

A key is shown once and stored as a hash; keys are made only from a session, so a
leaked key cannot mint its successor. Imported keys follow their source: the old router
token (`settings.authToken`, `MCP_ROUTER_TOKEN`) is imported on boot as a key with the
same value — and comes back on the next boot while the variable is still set — while
`MCP_ROUTER_API_KEY` changes and goes with the variable and refuses revocation. The
`manage-servers` scope counts only while the key's owner is an admin. Owner:
`server/src/auth/keys.ts`.

## Invariants

What always holds, and the code that enforces it.

| Invariant | Enforced by |
|---|---|
| The system shall serve a workspace's members only while the workspace and the member are both enabled. | `server/src/gateway/routes.ts` (a disabled workspace 404s), `server/src/gateway/members.ts::enabledMembers` |
| A workspace member shall run as its own instance, keyed `w:<workspace id>:<server id>`, independent of the base server's state. | `server/src/gateway/instance-key.ts::workspaceInstanceKey` |
| When a configuration table changes, the system shall reconcile the gateway from the store's `change` event; a resolver that needs the gateway settled shall await `applyConfig` after the write. | `server/src/config/store.ts::ConfigStore`, `server/src/gateway/reconcile.ts::reconcileOnChange`; GraphQL writes reload the store in `server/src/graphql/write-hooks.ts` |
| The system shall never send a secret value to the UI, nor filter or sort by one. | `server/src/graphql/secrets.ts::maskSecrets`, `server/src/graphql/secrets.ts::readsNoSecrets` |
| The system shall refuse `/mcp*` requests without a key unless `openMcp` is on and the router's address is private. | `server/src/auth/middleware.ts` (reads `openMcp` on every request) |
| A client shall never supply its own caller context: the system shall remove one it claims from every request it relays, whether or not the server is told its caller. | `server/src/gateway/caller-context.ts::withoutClaimedCaller`, called by both proxies and `server/src/gateway/subscriptions.ts` |
| The system shall never send a server the header a caller's credential came in. | `shared/src/config.ts::forwardHeadersSchema` (refuses `CREDENTIAL_HEADERS`) |
| The system shall gate every write that runs a command on the host behind `canManage`. | `server/src/core/context.ts` (`canManage`), `server/src/graphql/permissions.ts` |
| The system shall refuse to boot unless `DATABASE_URL` is a `postgres://` URL and the database is Postgres 18 or later. | server-kit's `prepareDatabase`, called from `server/src/index.ts` |
| Once the router is set up, the system shall refuse to demote or delete the last admin. | `server/src/auth/admin.ts::setUserRole`, `server/src/auth/admin.ts::deleteUser`, under one advisory lock |
| A spawned child shall receive only the pool's `MINIMAL_CHILD_ENV` allowlist plus its configured env, never the router's `process.env`. | `server/src/gateway/manager.ts` (`childEnv: MINIMAL_CHILD_ENV`) |

## Glossary

Grouped by area, in the order a newcomer meets them. The definition up to `Owner:`
reads without code; everything about the code comes after `Owner:`.

### Servers and sources

#### Server

An MCP server the router runs or proxies: installed from npm or PyPI, or
added by URL as a remote. It runs as a stdio child process or as a remote
streamable-HTTP connection, and is served at its own endpoint, in aggregates and in
workspaces. It is told its callers' caller context unless that is turned off. Owner: `shared/src/config.ts::serverConfigSchema`; the row in
`server/src/db/tables/servers.ts`.

#### Installer

The code that turns an install request into a server: it runs `npm install` into the
data dir or records a remote URL, and derives the transport — the package's `bin` for
npm, `uvx` for PyPI. Owner: `server/src/installer/installer.ts`.

### Endpoints and exposure

#### Endpoint

One HTTP door that serves MCP: `/mcp` (the aggregate), `/mcp/<name>` (one server),
`/mcp/w/<slug>` (a workspace). Each is one mcp-host handler, served to clients on both
protocol eras. Owner: `server/src/gateway/endpoint.ts::McpEndpoint`; mounted in
`server/src/gateway/routes.ts`.

#### Aggregate

An endpoint that merges many servers into one listing, with every name prefixed
`<server>__`. Owner: `server/src/gateway/aggregate-proxy.ts`.

#### Namespacing

The `<server>__` prefix an aggregate puts on tool, resource, template and prompt names,
so two servers can ship the same name; a call strips the prefix and routes to the
owner, split longest-prefix-first. Owner: `server/src/gateway/naming.ts::namespaceName`.

#### Workspace

A custom aggregate: a named, chosen subset of servers at `/mcp/w/<slug>`, with
per-member overrides. Owner: `shared/src/config.ts::workspaceConfigSchema`.

#### Workspace member

One server in a workspace, with optional overrides that apply to that workspace only:
`env`, `args`, `headers`, `url`, and what it is told of its callers (`forwardCaller`,
`forwardHeaders`). One left out follows the server. It runs as its own instance, so a workspace can run a
server that is turned off globally. Owner: `shared/src/config.ts::workspaceMemberSchema`;
`server/src/gateway/members.ts`.

#### Instructions

What a downstream server says about itself in its initialize result. A 1:1 endpoint
serves them verbatim; an aggregate merges its members' into one document, each under a
`## <server>` heading, and never starts a server just to read them. Owner:
`server/src/gateway/instructions.ts`.

### Instances

#### Instance

One downstream connection the gateway holds: a base server's, keyed by the server's id;
a workspace member's, keyed `w:<workspace id>:<server id>`; a session handle's, keyed
`<instance>:h:<handle>`. No key holds a name, so a rename never tears one down. Owner:
`server/src/gateway/instance-key.ts`; `server/src/gateway/manager.ts::GatewayManager`.

#### Isolation

Whether one server's callers share its instance (`shared`, the default) or each gets a
private one behind a session handle (`handle`). Owner:
`shared/src/config.ts::isolationSchema`.

#### Session handle

An opaque token (`ses_…`) that binds the credential that opened it to a private
instance of a stateful server: opened with `open_session`, closed with `close_session`,
reaped when idle or when the instance goes away. Owner:
`server/src/gateway/session-handles.ts`; `server/src/gateway/handles.ts::HandleLedger`.

### Access

#### Caller

Who a request comes from, read once from its credential: a session is an `operator`, a
key an `agent`, neither nobody. Owner: `server/src/auth/caller.ts::readCaller`;
`server/src/core/context.ts::createContextFactory`.

#### Caller context

What a server is told of the caller behind a proxied request, in the request's `_meta`:
the API key's id and name, its owner, the endpoint and workspace it came through, and
the client headers on the server's list, beside the request's trace context. Only the
router writes it. The header values are the client's own claims; the rest is what the
router checked. On by default, and set per server and per workspace member. Owner:
`server/src/gateway/caller-context.ts::CallerContext`, from
`server/src/core/request-caller.ts::RequestCaller`; the trace in
`server/src/gateway/trace-context.ts`.

#### Admin

The first account, then accounts others make admins. Only an admin's session changes
settings, people, keys and providers; a `canManage` caller is an admin's session, a key
with the `manage-servers` scope whose owner is an admin, or the key `MCP_ROUTER_API_KEY`
sets. Owner: `server/src/core/context.ts`; the `users` table
(`server/src/db/tables/users.ts`).

#### User

A signed-in person who is not an admin: sees servers without their commands, env or
headers, calls their tools, and keeps keys of their own. Owner: the `users` table
(`server/src/db/tables/users.ts`).

#### API key

A machine credential: shown once, stored as a hash, sent as `Authorization: Bearer` or
`x-api-key`. A key belongs to a person; with the `manage-servers` scope it may manage
servers and workspaces. Owner: `server/src/auth/keys.ts`; better-auth's
`apikeys` table.

#### Setup

How a router with no account gets its first one: an email address and a setup code, or
a first provider sign-in. The first account is the admin. Owner: server-kit's setup
gate, wired in `server/src/index.ts`; `SETUP_CODE` in `server/src/config/env.ts`.

#### Sign-in link

A one-time link that signs whoever opens it in as the person who made it, once, within
15 minutes — for signing in on another device. `node server/src/recover.ts` prints one
for the oldest admin and makes no account. Owner: server-kit's `createSignInLink`;
`server/src/recover.ts`.

#### OIDC provider

An identity provider people sign in through: the environment's (`OIDC_ISSUER` and
friends) or one paired from a setup URL by Dynamic Client Registration; several side by
side. Owner: `server/src/sso/`; `server/src/auth/better-auth.ts`.

#### openMcp

The setting that lets `/mcp*` take clients without a key. Off by default, and only in
effect while the router's address is private. A client that sends a key anyway is
still known by it. Owner: `openMcp` on
`shared/src/config.ts::settingsFileSchema`; enforced in
`server/src/auth/middleware.ts`.

### Remote sign-in

#### Remote OAuth sign-in

The router signing a person in to a remote MCP server that asks for an OAuth login:
the router is the OAuth client, the browser only carries the redirect, and the tokens
live in the server's row, refreshed by the SDK. Owner:
`server/src/oauth/service.ts::OAuthService`;
`server/src/oauth/provider.ts::StoredOAuthProvider`.

### Discovery

#### LAN server

An MCP server another machine announces over mDNS that the router offers to add — it
never adds one by itself. A server added this way remembers where it came from and
follows it to a new address. Owner: `server/src/discovery/lan-servers.ts`.

#### mDNS announcement

Each of the router's endpoints announced as its own `_mcp._tcp` service, while
`lanAdvertise` is on and the router is not bound to loopback. Owner:
`server/src/discovery/endpoints.ts::routerDoors`.

### Running the router

#### Gateway

The machinery that connects to downstream servers and serves the `/mcp*` endpoints:
the pool of instances, the proxies, the ledgers. Owner: `server/src/gateway/`.

#### ConfigStore

The in-memory cache over the configuration tables: every row read is validated against
the shared schemas, and every write emits `change`. Owner:
`server/src/config/store.ts::ConfigStore`.

#### Settings

The singleton row of router-wide values: port and bind address, timeouts, session
caps, the discovery switches, `openMcp`. Owner:
`shared/src/config.ts::settingsFileSchema`; `server/src/db/tables/settings.ts`.

#### Reconcile

Bringing the gateway's instances in line with the configuration: the store's `change`
event drives it. Owner: `server/src/gateway/reconcile.ts::applyConfig`,
`server/src/gateway/reconcile.ts::reconcileOnChange`.

#### Activity log

The bounded, in-memory ring of the newest proxied calls per server — arguments,
results, errors — kept for debugging, never written to disk. Owner:
`server/src/gateway/activity-log.ts::ActivityLog`.

### Internals

#### EndpointScope

The map from an endpoint's exposed names to their instance keys, so a `<server>__`
prefix resolves to an instance without any key holding a name. Owner:
`server/src/gateway/endpoint-scope.ts`.

#### InFlightLedger

The count of requests the router has running on each instance, used to name the
session a downstream elicitation or log line belongs to, by elimination. Owner:
`server/src/gateway/in-flight.ts::InFlightLedger`.

#### SubscriptionLedger

The count of sessions holding each downstream resource URI, so an unsubscribe is
forwarded only when the last holder lets go. Owner:
`server/src/gateway/subscriptions.ts::SubscriptionLedger`.

## Retired words

Words nobody should write any more, and the glossary word to use instead.

| Retired | Use instead |
|---|---|
| REST API, the `/api` routes | GraphQL management — `/graphql` and `/admin/mcp` ([0002](decisions/0002-management-is-graphql-not-rest.md)) |
| Router token, `authToken` | API key |
| `authEnabled` | Nothing — ignored; `openMcp` opens `/mcp*` at a private address |
| AI Catalog, Server Card | Nothing — removed; endpoints are mDNS announcements ([0011](decisions/0011-mdns-without-catalog-or-server-cards.md)) |
| Project (custom project aggregates) | Workspace |
| Registry, MCP registry | Nothing — removed; servers are installed from npm or PyPI ([0013](decisions/0013-no-mcp-registries.md)) |

## Explain test

A caller — an admin, a user, or an agent with an API key — reaches the router through
an endpoint: `/mcp` for the aggregate, `/mcp/<name>` for one server, `/mcp/w/<slug>`
for a workspace. Each endpoint lists the tools, resources and prompts of its servers,
namespaced `<server>__` on the aggregates, and a call routes to the server's instance —
the downstream connection the gateway holds, spawned lazily for a stdio server or
dialed for a remote one. A workspace member runs as its own instance, with its own
overrides; a server set to `handle` isolation gives each caller a private instance
behind a session handle. The configuration lives in Postgres behind the ConfigStore:
every change reconciles the gateway, and the GraphQL API and the web UI manage
servers, workspaces, settings, people and keys.