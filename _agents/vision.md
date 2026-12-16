# Vision

What MCP Router is for. This file lives at `_agents/vision.md`. It is the user's
statement of purpose: change a goal or a non-goal only with their agreement. What the
project is made of is in [domain-model.md](domain-model.md); where its code is, in
[map.md](map.md).

## Purpose

MCP Router is one endpoint for every MCP server: it installs servers from registries,
npm or PyPI, runs stdio servers as lazily-spawned children or proxies remote ones, and
re-exposes them all over streamable HTTP — per server, as one merged aggregate, and as
per-workspace custom aggregates. It is self-hosted: configuration lives in Postgres and
is managed from a web UI, a GraphQL API, and an MCP management door.

## Who uses it

| Who | Uses it to |
|---|---|
| The self-hoster (the admin) | run one router for their home or team, and manage servers, workspaces, people and keys from the web UI |
| MCP clients (Claude Code, any streamable-HTTP client) | one URL and one API key instead of configuring every server in every client |
| Agents and services | API keys to call tools; `MCP_ROUTER_API_KEY` for headless management with no one signed in (e.g. ai-router) |

## Goals

- Install MCP servers from registries (default: the official registry at
  registry.modelcontextprotocol.io), npm and PyPI; run stdio servers as lazily-spawned
  children and proxy remote streamable-HTTP servers.
- Full MCP passthrough on both protocol eras (2026-07-28 stateless, 2025 sessions):
  tools, resources, resource templates, prompts, completions, logging and resource
  subscriptions.
- Per-server routes, one merged aggregate with `<server>__`-namespaced names, and
  workspaces — chosen subsets of servers with per-member overrides, each member an
  isolated instance.
- OAuth sign-in for remote servers that ask for a login, with the tokens kept and
  refreshed by the router.
- LAN discovery in both directions over mDNS: announce the router's endpoints, and
  offer servers other machines announce.
- One Docker image running beside Postgres 18, with documented upgrade paths from 2.x
  and 3.x installs.

## Non-goals

What it deliberately does not do, and what it leaves to other tools.

- Not an agent runtime: it makes no LLM calls. `@cubicecho/agent-core` is deliberately
  out — the router routes, it does not think. Use an agent framework for that. See
  [0010 — No LLM calls: agent-core is out](decisions/0010-no-llm-calls-agent-core-is-out.md).
- Not a REST API: management is GraphQL at `/graphql` and the MCP door at `/admin/mcp`;
  the old `/api` is gone. See
  [0002 — Management is GraphQL, not REST](decisions/0002-management-is-graphql-not-rest.md).
- Not for direct internet exposure: it speaks plain HTTP. Put it behind a
  TLS-terminating reverse proxy (Caddy, nginx, Traefik), or keep it on localhost or a
  private network.
- No AI Catalog and no Server Cards: discovery is announcement-only — both were removed
  with `@cubicecho/mcp-discovery` 0.9. See
  [0011 — mDNS announcements without a catalog or Server Cards](decisions/0011-mdns-without-catalog-or-server-cards.md).
- No hand-editable config files: configuration is in Postgres, managed through the UI
  or GraphQL, with no file watcher. PGlite is for tests only, never a deployment. See
  [0001 — The configuration lives in Postgres](decisions/0001-config-lives-in-postgres.md).

## Stage

In use. Released as v7.x to Docker Hub and GHCR by semantic-release, with documented
upgrade paths from 2.x and 3.x installs. That makes an upgrade path and a boot refusal
part of "done": a change that would strand an existing install needs a migration, a
documented refusal, or both.