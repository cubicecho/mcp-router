---
status: accepted
date: 2026-12-24
decision-makers: vantreeseba
---

# Servers are installed from npm and PyPI, not from MCP registries

## Context and Problem Statement

The router browsed MCP registries (the official one was seeded) and installed servers from
their entries. Nobody used it, and it cost a client for an outside API, a table, GraphQL
fields, admin MCP tools, a page and an install dialog to maintain. Servers installed that
way carried a source of `{ "type": "registry", ... }`, which the shared schema checks each
time a row is read.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: remove registries, and rewrite each registry source as the npm or PyPI package the server runs, or as a remote | Chosen |
| Remove registries, and record every such server as a remote | Simpler, but loses which package a server came from for good |
| Keep reading the old source type | The type would stay in the contract for a feature that is gone |

## Decision Outcome

Chosen option: "rewrite the source", because nothing decides behaviour on it and the
package can be read from the server's transport.

The `convert_registry_sources` migration rewrites stored rows, and
`server/src/config/registry-source.ts::convertRegistrySource` does the same for server
files imported from an old data directory. Both are tested against one table of cases. The
name, transport, env vars and env var hints are left as they are. The `drop_registries`
migration removes the table, and an old `registries.json` is never read.

### Consequences

* Good, because installing has two sources, and no outside registry API to follow.
* Bad, because a server that is only listed in a registry is installed by its package name
  or added by URL, with its env vars typed by hand.
* Bad, because there is no way back: custom registries are deleted, so returning to 7.x
  takes a database backup.
