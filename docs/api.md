# API reference

## Management API: GraphQL

The router is managed through GraphQL at `POST /graphql`. The UI sends its session (`Authorization: Bearer <session>`);
an agent or script sends an API key (`Authorization: Bearer <api-key>` or `x-api-key: <api-key>`).
The same schema is offered to agents as MCP tools at `/admin/mcp`. There is no REST API: the routes that were under
`/api` were removed, and each has a GraphQL operation in their place (the table in
[SPECS.md](../SPECS.md#no-rest-api) maps them one to one).

**The schema documents itself.** Every field has a description. Outside production, open `/graphql` in a browser for
GraphiQL, which browses the schema and runs operations. In production only a signed-in operator may introspect
(server-kit's `useIntrospectionGate`): an anonymous or agent `__schema`/`__type` query is refused, and no error carries a
"Did you mean" hint. `npm run codegen` prints the served schema to `server/__generated__/schema.graphql`, so nothing
needs a live server's.

```sh
curl -s http://localhost:3000/graphql \
  -H "x-api-key: $MCP_ROUTER_API_KEY" -H 'Content-Type: application/json' \
  -d '{"query":"{ routerStatus { version serverCount runningCount } }"}'
```

### What is there

| To | Use |
| --- | --- |
| Read the router's status | `routerStatus` |
| List servers, and their live state | `servers`, `server(where)`, `serverRuntimes`, `serverRuntime(id)` |
| Install, edit, remove a server | `installServer(input)`, `updateServer(id, input)`, `deleteServer(id)` |
| Restart a server (after env edits) | `restartServer(id)` |
| Sign a remote server in or out | `checkServerOAuth(id)`, `startServerOAuth(id, origin)`, `signOutServerOAuth(id)` |
| List what a server offers | `serverTools(id)`, `serverResources(id)`, `serverPrompts(id)` |
| Try a server's tool, resource or prompt | `callServerTool(id, tool, arguments)`, `readServerResource(id, uri)`, `getServerPrompt(id, prompt, arguments)` |
| Read or clear a server's activity | `serverActivity(id)`, `clearServerActivity(id)` |
| List, save, delete workspaces | `workspaces`, `workspace(where)`, `saveWorkspace(input)`, `deleteWorkspace(where)` |
| The same for a workspace | `workspaceTools(id)`, `workspaceResources`, `workspacePrompts`, `workspaceActivity`, `clearWorkspaceActivity`, `callWorkspaceTool(id, tool, arguments)`, `readWorkspaceResource(id, uri)`, `getWorkspacePrompt(id, prompt, arguments)` |
| Change settings | `updateSetting(set, where: { id: { eq: 1 } })` |
| Servers found on the network | `lanServers`, `setLanServerDismissed(key, dismissed)` |
| Re-read config from the database (was `POST /api/reload`) | `reloadConfig` |

### Signing in and API keys

| To | Use | Who |
| --- | --- | --- |
| How people sign in (the setup form, the OIDC buttons) | `authConfig` | anyone but an API key, signed out too |
| How OIDC is set up, and whether the caller may pair | `ssoSetup` | anyone but an API key, signed out too |
| Set up a router with no account: make the first one, an admin, and sign it in | `setUp(email, code)` | anyone but an API key, while there is no account |
| Make a link that signs another device in as you, once, for 15 minutes | `createSignInLink` | a session |
| Sign in with such a link, or one from the recovery command | `spendSignInLink(token)` | anyone but an API key |
| Change your address while nothing has verified it | `changeEmail(newEmail)` | a session |
| Swap the OIDC callback's one-time token for a session | `verifyOidcSignIn(token)` | anyone but an API key |
| Pair or disconnect an OIDC provider from a setup URL | `pairSso(setupUrl, setupCode)`, `unpairSso(providerId)` | the admin, or on a router with no accounts whoever has the setup code |
| The signed-in person | `me` | a session |
| Sessions | `getSession`, `listSessions`, `signOut`, `revokeSession(token)`, `revokeSessions`, `revokeOtherSessions` | a session |
| API keys | `apiKeys`, `createApiKey(name, expiresInDays)`, `revokeApiKey(id)` | a session |

`setUp` and `spendSignInLink` answer `{ token, userId }`: `token` is the new session's bearer token. `setUp` needs
the setup code (`SETUP_CODE`, or the one in the boot log) unless `OPEN_SETUP` is on. `authConfig.setup` is
`{ needsCode, codeIsInLog, endsAt }` while the router has no account, and null after; it never holds the code.
`createSignInLink` answers `{ token, expiresAt }`; the link is `<router>/auth/link#token=<token>`. Setting up, pairing signed out and
spending a link are throttled per address.

`createApiKey` answers `{ key, apiKey }`: `key` is the whole key, shown this once; only its hash is kept. A key
that is left out `expiresInDays` never expires. `apiKeys` lists the key `MCP_ROUTER_API_KEY` sets with
`fromEnvironment: true`; `revokeApiKey` refuses it with `CONFLICT`, since the variable sets it.

**Who may call what.** The caller comes from the credential: a session is the operator, an API key an agent, neither
nobody. An agent reads and uses what is there, without the servers' credentials, as a user does. An admin, or a key an
admin made with `canManage`, or the key `MCP_ROUTER_API_KEY` sets (for a service such as ai-router that runs the
router headless), manages servers and workspaces. Only an admin, signed in, edits settings,
providers and people (`people`, `setUserRole`); only a person manages keys, their own or, for an admin, everyone's.

A workspace's try-it calls take the name its aggregate shows (`<server>__<tool>`) and run on that member's own
instance, with the workspace's overrides. Every try-it call is recorded in the activity log.

A tool call answers `{ content, structuredContent, isError }`: `isError: true` is a tool that reported its own
failure, which is still an answer. A server that fails is an error.

### Errors

A refused operation answers `200` with `errors`, each with `extensions.code` (`BAD_USER_INPUT`, `NOT_FOUND`,
`CONFLICT`, `FORBIDDEN`, `UPSTREAM_FAILED`, `UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `QUERY_TOO_COMPLEX`, …) and, where there
is more to say, `extensions.detail` (a child's stderr, the field a value broke). Branch on the code, never on the
message. A request with no credential, or a dead one, is still answered `200`, each field refused as
`UNAUTHENTICATED`, because `/graphql` is also where signing in happens. Two different keys in `Authorization` and
`x-api-key` are `BAD_USER_INPUT`. A sign-in step tried too often from one address is `TOO_MANY_REQUESTS`, with
`extensions.retryAfter` in seconds.

Every list takes `limit`. Operations are bounded in depth, aliases and cost, and refused as `QUERY_TOO_COMPLEX` past
them.

## Health

`GET /healthz` takes **no auth**: `{ "ok": true, "version": "…" }`, or 503 with `"ok": false` while Postgres does not answer. It is what the container healthcheck calls.

## MCP endpoints

All three speak streamable HTTP and take an API key, as `Authorization: Bearer <api-key>` or `x-api-key`, and nothing
else: a UI session never opens them. When an admin turns on `openMcp` (**Open /mcp without a key** in Settings) they
are open without a key, but only while the router's address (`PUBLIC_URL`, or localhost) is a private one;
`routerStatus.mcpOpen` says whether it is in effect. A key sent to an open endpoint still says who is calling, and one
that does not hold is ignored. Otherwise no key or a dead one is a `401`, two different keys a
`400`. `/graphql` and `/admin/mcp` always need a session or a key.

| Endpoint | Purpose |
| --- | --- |
| `POST/GET/DELETE /mcp/<name>` | Proxy 1:1 to that server (tools, resources, prompts) |
| `POST/GET/DELETE /mcp` | Aggregate of all enabled servers, `<server>__` name prefix |
| `POST/GET/DELETE /mcp/w/<slug>` | A workspace's custom aggregate — same `<server>__` prefix, over its members only |

All three forward downstream `instructions`. See
[Connecting MCP clients](../README.md#connecting-mcp-clients) in the README.

`/admin/mcp` is a different thing: the router's own management API as MCP tools (`install_server`, `servers`,
`restart_server`, …), for an agent that manages the router rather than one that uses its servers. It takes an API key
or a session, answers a request with neither with a `401`, and permissions decide which tools each may call.

Refused requests on these endpoints answer with a JSON body `{ "error": "...", "code": "...", "detail": "..." }` and
the status the code maps to (`NOT_FOUND` 404, `UNAUTHENTICATED` 401, …).

### Who is calling

The router tells each server who made a request, so one server can treat its callers differently. It is on for every
server until **Tell the server who is calling** is turned off in the server's edit dialog, or for one workspace in the
workspace's overrides. A server reads it from the request's `_meta`:

```jsonc
"_meta": {
  "io.github.cubicecho.mcp-router/caller": {
    "owner": "key:0197c1f0-…",       // the API key's id, "user:<id>" for a person, or "anonymous" on an open /mcp
    "keyName": "build agent",        // left out without a key
    "userId": "0197c1ee-…",          // the key's owner, or the person; left out when a key has no owner
    "endpoint": "workspace",         // "aggregate", "server", "workspace" or "ui"
    "workspace": "coding-assistant", // the slug, when it came through a workspace
    "headers": { "x-run-id": "42" }  // the allow-listed headers the client sent
  },
  "traceparent": "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
  "tracestate": "vendor=1"           // only when the client sent one
}
```

It comes with `tools/call`, `resources/read`, `prompts/get`, `completion/complete` and the four list requests.
Subscriptions, `logging/setLevel` and the lists the router's own UI shows carry no caller.

A call from the UI's try-it panels says `"endpoint": "ui"`, with `workspace` when it was made in one, and names the
person signed in: `owner` is `user:<id>`, and there is no `keyName`. Its `headers` hold the listed
headers the UI's own request carries: none for the default list, but `user-agent`, or an `x-forwarded-for` from a reverse
proxy, arrives if you list it. The same mutations called with an API key say `"ui"` too, but name the key and pass on
the listed headers of that request.

- **Trust it only from the router.** The router removes a caller block a client sends, so a client can't pretend to be
  someone else through it. Anyone who reaches your server some other way can send whatever they like. Give the
  server a token of its own, set it as a header on the server in the router, and believe the block only on requests
  that carry it.
- **`headers` are the client's own claims.** The router passes their values on as sent. Use them to label or group, never
  to decide what a caller may do; `owner` is what the router checked.
- **Use `owner` or `userId` as the key, not `keyName`.** Two keys can have the same name.
- **Keep lists the same for every caller.** Clients cache what a server lists, and the router keeps each tool's output
  schema from the latest list, whoever asked for it. Refuse the call instead of hiding the tool.
- **`traceparent` and `tracestate`** are [W3C Trace Context](https://www.w3.org/TR/trace-context/): the client's, from its
  request's `_meta` or else its HTTP headers, or a new trace the router starts.

## Discovery

The router serves no discovery documents: there is no AI Catalog and no Server Card. With **Announce this router** on,
each MCP endpoint (the aggregate, every enabled server and every enabled workspace) is announced over mDNS as an
`_mcp._tcp` service of its own, and says what it is through MCP itself.

| Instance name | Path | TXT `headers` |
| --- | --- | --- |
| `MCP Router on <instanceId>` | `/mcp` | `Authorization` |
| `MCP Router on <instanceId>: <server>` | `/mcp/<server>` | `Authorization` |
| `MCP Router on <instanceId>: w/<slug>` | `/mcp/w/<slug>` | `Authorization` |

`headers` names the header a client must send, never its value, and is left out while `openMcp` has opened the
endpoints. A `.` in a name is announced as `-`, and a name longer than a DNS label (63 bytes) is cut, and ends in `~`
and six hex characters of a hash of the whole name. When two endpoints would go out under the same name (a server
`foo.bar` beside `foo-bar`), the one whose name has no dot keeps it, and the other ends in ` #` and six hex characters
of a hash of its name. A client learns what an endpoint is from `server/discover`, or from `initialize` on this router, which is
still on the 2025 protocol: `serverInfo.name` is `mcp-router` for the aggregate and a workspace, and
`mcp-router/<server>` for a server. Both need the key.
