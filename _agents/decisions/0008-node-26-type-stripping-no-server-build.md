---
status: accepted
date: 2026-11-27
decision-makers: vantreeseba
---

# Node 26 type stripping: the server has no build step

## Context and Problem Statement

The server used to have a `tsc` build step: production ran the compiled output while
development ran the sources with `--watch` — two artifacts to keep in step, and the
shipped copy was not the reviewed one. Node 26 strips TypeScript types natively, so
the sources run directly; `shared/` was already imported as raw `.ts` through its
workspace link.

## Considered Options

| Option | Why not |
|---|---|
| The chosen option: run the `.ts` sources directly with Node 26 type stripping | Chosen |
| Keep the `tsc` build step and run the compiled server | A second artifact that dev does not run and review does not see; `tsc --noEmit` already checks everything |

## Decision Outcome

Chosen option: "run the `.ts` sources directly", because dev then runs exactly what
production runs, and there is no build to drift.

`npm start` runs `node server/src/index.ts`; `tsc` only checks (`noEmit`); `npm run
build` is the web UI's bundle only. The costs are written into the code style:
relative imports in `server/` and `shared/` carry `.ts` extensions (type stripping
does not rewrite them), and only erasable syntax is allowed (`erasableSyntaxOnly` in
`tsconfig.base.json`). The decision is the "Server runtime" row of SPECS.md,
"Decisions (locked)".

### Consequences

* Good, because one artifact exists: the sources both dev and prod run.
* Good, because startup needs no build, and CI typechecks instead of compiling.
* Bad, because every relative import must name its `.ts` file, and syntax that needs
  transformation (enums, namespaces, parameter properties) is out.
* Revisit if Node drops type stripping, or the server grows code that needs a real
  bundler.