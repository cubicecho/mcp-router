---
status: accepted
date: 2026-12-24
decision-makers: vantreeseba
---

# Only callers who manage servers read the activity log

## Context and Problem Statement

An activity entry holds a call's arguments and result, and doesn't say who made the call.
Any signed-in person and any API key could read every entry, so one user could read
another's data. Who may read the log?

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: `canManage` callers, who may already clear it | Chosen |
| Record the caller with each entry, and show a person their own calls and an admin everyone's | Changes what is recorded, and a call through an open `/mcp` has no caller to record |
| Leave it shared, without arguments and results for anyone but an admin | Still shows everyone which tools and resources others use, and an error's text can hold data |

## Decision Outcome

Chosen option: "`canManage` callers", because it closes the leak with the rule that
already guards clearing, and records nothing new about anyone.

`serverActivity` and `workspaceActivity` take `canManage` in
`server/src/graphql/permissions.ts`, which covers `/graphql` and `/admin/mcp` alike. The
UI leaves out the Activity tab for everyone else.

### Consequences

* Good, because reading and clearing the log follow one rule.
* Bad, because a user can't look back at their own calls; a try-it call still shows its
  result when it is made.
* Bad, because a script that reads activity needs a key that may also manage servers.
* Revisit if users need their own history: that takes recording the caller first.
