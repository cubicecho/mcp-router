---
status: accepted
date: 2026-11-27
decision-makers: vantreeseba
---

# Secrets are plaintext in the database

## Context and Problem Statement

The router must be able to read its secrets to do its job: `env` values and transport
headers to spawn and dial downstream servers, OAuth tokens to refresh them. It has
never encrypted them — the scaffold kept them plaintext in the JSON config files
(mode 0600) — and encrypting them at rest would need a key the router itself holds, on
the same host, in the same container, which raises no real bar against anyone who can
read the database and adds a key-management burden to a self-hosted app. What changed
on 2026-11-27 is where they live: the database (see
[0001 — The configuration lives in Postgres](0001-config-lives-in-postgres.md)).

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: plaintext in the database, never sent to the UI | Chosen |
| Encrypt secrets at rest | The decryption key would live beside the data it protects — false confidence for anyone who can read the database, plus key management for every self-hoster |

## Decision Outcome

Chosen option: "plaintext in the database", because the router has to read the values
on every spawn, dial and refresh, and an encryption key stored next to them protects
nothing.

The servers' `env`, transport `headers` and `oauth` columns, and the OIDC pairing's
client secret are plaintext; API keys are stored as hashes and sessions as better-auth's
random tokens. What keeps the exposure bounded is the edge, not the storage: the
GraphQL layer never sends a secret to the UI and refuses to filter or sort by one
(`server/src/graphql/secrets.ts`). The decision is the "Secrets" row of SPECS.md,
"Decisions (locked)".

### Consequences

* Good, because there is no key to manage, back up or leak, and spawning and refresh
  never depend on a second secret store.
* Good, because the masking is one enforced place (`maskSecrets`, `readsNoSecrets`)
  rather than a rule every field remembers.
* Bad, because anyone who can read the Postgres database, its volume or a dump of it
  can read the secrets: protect the database and keep backups equally private (README,
  "Security notes").
* Revisit if a deployment arises where the database is readable by parties who must not
  see the secrets.