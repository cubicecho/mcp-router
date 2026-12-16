---
status: accepted
date: 2026-11-27
decision-makers: vantreeseba
---

# better-auth's endpoints are GraphQL fields, never its REST routes

## Context and Problem Statement

better-auth ships REST routes for sign-in, sessions, API keys and more. Mounting them
would give the router two parallel API surfaces — better-auth's REST beside the
app's own GraphQL — with two permission stories and two error shapes, and the app's
permissions (graphql-casl over the caller's credential) would not see them.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: better-auth's endpoints as GraphQL fields, via `@cubicecho/graphql-better-auth` | Chosen |
| Mount better-auth's REST routes | A second API surface beside `/graphql`, outside the app's permission and error handling |

## Decision Outcome

Chosen option: "better-auth's endpoints as GraphQL fields", because the UI then has
one API to talk to, typed like every other operation, behind the same credentials.

The endpoints are hand-wired fields (`server/src/auth/endpoints.ts`); only the OIDC
start and callback remain Express routes, because a browser has to be redirected
there. The caller's role (`operator`/`agent`) is read once from the credential in
`server/src/core/context.ts::createContextFactory`. The decision is the "Auth" row of
SPECS.md, "Decisions (locked)".

### Consequences

* Good, because one schema means one place where who-may-do-what is decided, and the
  UI's codegen types the auth calls like the rest.
* Good, because the OIDC callback's browser flow stays a plain Express route instead
  of being bent into GraphQL.
* Bad, because every better-auth feature has to be wired as a field by hand.
* Revisit if `@cubicecho/graphql-better-auth` cannot carry an endpoint the UI needs.