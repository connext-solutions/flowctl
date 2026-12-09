---
type: ADR
id: "0046"
title: "flowctl init scaffolds a project without a trust store, never overwrites, and is the third unguarded command"
status: accepted
date: 2026-12-03
---

## Context

A new user had to hand-write `flowctl.config.yaml`, create `.flows/` and remember which paths to keep out of git
before the first run. ADR 0025 section 3 lets only `--help` and `trust init` run without a trust store, because every
other command can run a browser, a shell or a network call, or write flows, sessions or reports. A scaffold command
needs no store: it must run before `trust init`, in a directory that has no config yet.

## Decision

- `flowctl init [--base-url <url>] [--dir <path>]` writes, in `--dir` (default: the current directory):
  `flowctl.config.yaml` (`flowsDir: .flows`, a `local` env from `--base-url`, default `http://localhost:3000`, and a
  `user` profile), `.flows/example.yaml` (a flow with no comments that reloads the start page and asserts no console
  errors), and `.flows/.runs/` plus `.flows/.auth/` in `.gitignore` when no line names them. A rerun adds nothing twice.
- It runs no model, opens no browser, makes no network call and never reads, opens or creates the trust store, a
  credential, a session or a hook. A `--base-url` with a user or password, or without `http(s)://`, is refused; only its
  origin is kept.
- It never overwrites. An existing config, example flow, or a symlink in the place of `.flows` or `.gitignore` is a
  `ConfigError` (exit 2) that names what to remove, raised before the first write.
- The registry lists `init` as unguarded, and the test that pins the unguarded set now reads `--help`, `init`,
  `trust init`. This narrows the "write only the store" wording of ADR 0025 section 3: `init` writes project files, but
  none a run trusts. The scaffolded env is still unclassified, so nothing runs until the owner runs `flowctl trust init`
  and `flowctl trust add project`.
- The logic is `initProject` in core; the CLI parses flags, calls it and prints the next steps.

## Options considered

- **A guarded command.** Impossible: the project has no config and the machine may have no store.
- **Interactive prompts.** Refused: stdin may not be a terminal, and the flags with safe defaults give the same result.
- **Merge into an existing config.** Refused: editing a file the owner wrote risks losing their settings; refusing is
  predictable.
- **Write the root `.gitignore` as `.flows/*`.** Refused: flows are meant to be committed; only `.runs/` and `.auth/` are not.

## Consequences

**Easier:** one command from an empty repo to a replayable example; the evidence and session paths are ignored from
the start.

**Harder:** a second place (`init`) writes a config, so a config key added later needs its default checked here.

**Revisit when:** a project needs more than one env or profile at setup, or a framework preset (the dev server port)
is wanted.
