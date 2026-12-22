---
type: ADR
id: "0051"
title: "Tapflow mobile target: the verdict is Tapflow's exit code and JUnit, and the relay, token variable and envs come from an owner-signed trust-store section"
status: proposed
date: 2026-12-22
---

## Context

Tapflow (https://www.tapflow.dev) is a self-hosted service that streams iOS and Android simulators. A relay, by
default `http://host:4000`, takes an uploaded build, and `tapflow flow run` drives a device through flow files.
flowctl is asked to run mobile flows through it with the same guards as the web.

Facts that shape the design:

- A flowctl verdict comes only from deterministic checks, never from a model (invariant 1, ADR 0004). Tapflow has its
  own runner, which reports through an exit code and a JUnit file.
- The relay receives the build and a token. It is normally a private or LAN address on plain `http`, which the web
  guards do not know. Listing it as an env `callOrigin` would be too broad: `callOrigins` let pages of an env send
  requests, cookies included, and carry no notion of which secret may be sent where.
- A token variable named in the repo config could be any variable of the caller's environment (`AWS_SECRET_ACCESS_KEY`,
  `GITHUB_TOKEN`). The repo is not trusted to choose it.
- `tapflow flow run` is marked Experimental upstream. Its flags and output may change.

## Decision

Implemented in `core` and the CLI by this ADR's first slice (1 to 5); decisions 6 to 8 bind the runner package.

1. **Config.** An optional `tapflow` block in `flowctl.config.yaml`, strict like `system1`: `relayUrl` (`ws`, `wss`,
   `http` or `https`; host and optional port only: no user, password, path, query, hash, backslash, whitespace or
   control character; at most 256 characters), `tokenEnv` (an exact variable name that is not `__proto__`,
   `constructor` or `prototype`), `device` (`/^[A-Za-z0-9][A-Za-z0-9._ :()-]{0,127}$/`, so it never starts with `-`),
   `build` (`path`, `platform` `ios` or `android`), `flows` (at most 64 globs) and `allowedEnvs` (default `local` and
   `staging`). `build.path` and `flows` are relative to the config: no absolute path, no `..` segment, no NUL,
   backslash or drive letter, no leading `-`, at most 256 characters.
2. **Trust store section.** A new owner-signed scalar section `tapflow` in `trust.json`, modelled on `system1`:
   `allowedOrigins` (exact `http` or `https` origins; `ws` and `wss` are stored as those, default ports dropped, host
   lowercase without a trailing dot), `tokenEnvs` (variable names) and `allowedEnvs`. The section is optional, so the
   store version stays `1` as it did when `system1` was added; rotation re-signs it. It is granted with
   `flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`, interactive like `trust add system1`.
3. **Granting vets the entry.** The env must be trusted and not production. The relay must not be on a production
   origin's host, on the host of a production env or of its origins (`productionOriginFor` and `productionHosts`), or the
   env's own origin. Plain `http` or `ws` is accepted only for a loopback or private-network host. The token variable
   must be an exact name that is not a System 1 key variable of the same store; `trust add system1` refuses a variable
   that is already a Tapflow token, so one variable never carries two secrets.
4. **Narrowing.** The repo can only choose among what the section holds. `effectiveConfig` turns Tapflow off, with a
   reason on `trustView.tapflowRefused`, when the section is missing, the relay origin is not in `allowedOrigins`, the
   relay is on a production host, or `tokenEnv` is not in `tokenEnvs`. Otherwise `tapflow.allowedEnvs` keeps the envs
   that are in the section's `allowedEnvs`, are in the config and are classed `local` or `shared`; each dropped env
   is one warning. `resolveTapflow(cfg, env)` accepts only a `tapflow` object that `narrowTapflow` made, so a caller that
   copies an effective config and swaps the block is refused.
5. **No `target.scope`.** Other origins a run reaches are intersected with the repo's `target.scope` (ADR 0024 section 3).
   Tapflow honours only the owner's grant: the relay is not a page origin of the env, and a scope list would add a
   second way to say the same thing. Revisit if scope grows beyond page origins.
6. **Verdict (runner).** The status comes from the exit code and the JUnit file and from nothing else. Exit `0` with a
   readable JUnit that holds at least one testcase and no failure or error element is `passed`. Exit `0` with a
   failure or error element is `failed`. Exit `0` with an unreadable JUnit, or with zero testcases, is `error`: a run
   that proved nothing is never a pass. Exit `1` is a product failure, `failed`. Exit `2`, and any other exit, is
   `error`. Output text and screenshots are evidence and are never parsed for a verdict. No model is asked.
7. **Process rules (runner).** Start `tapflow` with `spawn` and an argv array, never a shell, and put `--` before
   positional arguments. Build the child's environment from an allowlist the caller writes, never from a copy of
   `process.env`. Read the token only where it is used, as `Object.hasOwn(process.env, name)` then the value; never put
   it in argv, a log, a result or evidence, and redact it from the child's stdout, stderr and the JUnit file before
   they are stored. Use only the canonical `relayUrl` that `resolveTapflow` returns.
8. **Network rules (runner).** Any `fetch` or HTTP call to the relay uses `redirect: 'error'` and never follows a
   redirect to another origin.

## Options considered

- **Env `callOrigins` for the relay** (the first draft): reuses `trust add origin`, but grants page requests with
  cookies, does not bind a token variable and mixes two meanings. Rejected after review.
- **A model judges the run from screenshots**: refused by ADR 0004.
- **Trust a relay because its address is private**: refused; a LAN host can still be another team's machine.

## Consequences

Easier: the owner states once which relay, which token variable and which envs; the repo cannot widen them; the verdict
is reproducible from the exit code and JUnit.

Harder: a new store section and one more `trust` command; a relay whose address changes needs a new grant; the verdict
is only as good as Tapflow's own checks.

Revisit when: Tapflow marks `flow run` stable, a second service of this kind appears (a shared "external service"
section would then pay off), or Tapflow reports a result that exit codes and JUnit cannot express.
