---
status: accepted
date: 2026-12-04
decision-makers: vantreeseba
---

# mDNS announcements without a catalog or Server Cards

## Context and Problem Statement

LAN discovery began with the router serving an AI Catalog and Server Cards — discovery
documents describing its endpoints. `@cubicecho/mcp-discovery` 0.9 removed both: a
card is a second source of truth about an endpoint that already announces itself over
mDNS, and the two drifted.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: announcement-only — each endpoint is its own mDNS instance | Chosen |
| Keep serving the AI Catalog and Server Cards | Removed upstream in mcp-discovery 0.9; they duplicated what the announcement and MCP's own handshake already say |

## Decision Outcome

Chosen option: "announcement-only", because one endpoint then has one truth: what it
is comes from MCP itself (`serverInfo.name`), and the announcement carries where to
reach it.

While `lanAdvertise` is on and the router is not bound to loopback, each MCP endpoint
is announced as its own `_mcp._tcp` instance — the aggregate, every enabled server and
every enabled workspace — with the list built in
`server/src/discovery/endpoints.ts::routerDoors`. Those names, and the
`MCP Router on ` instance prefix, are how a router tells another router's endpoints
apart, in place of the card's old role metadata; a link saved in the old card form is
read by its URL only and never moved (`server/src/config/rows.ts`). The contracts are
in SPECS.md, "mDNS announcements (no discovery documents)" and Phase 7 D5.

### Consequences

* Good, because there is no discovery document to keep in step with the config.
* Good, because two routers never add each other in a loop: each recognises the
  other's endpoints by the names MCP itself reports.
* Bad, because older tools that read cards find nothing, and links saved from cards do
  not follow a server to a new URL.
* Revisit if a consumer needs a catalog of endpoints without connecting to each one.