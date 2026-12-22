---
type: ADR
id: "0051"
title: "Tapflow mobile target: the verdict is Tapflow's exit code and JUnit, and each relay, token variable and env comes from an owner-signed grant in the trust store"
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

Decisions 1 to 6 are implemented in `core` and the CLI by the first slice (this change). Decisions 7 to 10 bind the
runner package and are not implemented here. The status stays `proposed` until the runner lands.

1. **Config.** An optional `tapflow` block in `flowctl.config.yaml`, strict like `system1`: `relayUrl` (`ws`, `wss`,
   `http` or `https`; host and optional port only: no user, password, path, query, hash, backslash, whitespace or
   control character; at most 256 characters; no empty host label, no unspecified or link-local address), `tokenEnv`
   (`/^[A-Z][A-Z0-9_]*$/`, which also keeps every object-prototype key out), `device`
   (`/^[A-Za-z0-9][A-Za-z0-9._ :()-]{0,127}$/`, so it never starts with `-`), `build` (`path`, `platform` `ios` or
   `android`), `flows` (at most 64 globs) and `allowedEnvs` (default `local` and `staging`).
   - `build.path` is relative to the config and ends in `.app.zip`, `.tar.gz`, `.tgz` or `.apk` (not `.ipa`: Tapflow
     refuses device builds). No segment starts with a dot, so `.env`, `.git/config` and `.ssh` are out; there is no `..`,
     wildcard, absolute path, backslash, drive letter, leading `-` or any of `{ } [ ] ( ) ! : " < > |`, and no segment
     ends in `.` or a space.
   - `flows` follow the same rules but may use `*` and `?`.
2. **Grants are tuples.** A new owner-signed scalar section `tapflow` in `trust.json` holds
   `grants: [{ env, origin, tokenEnv }]`. A grant is one env, one exact `http` or `https` relay origin (`ws` and `wss`
   are stored as those, default ports dropped, host lowercase without a trailing dot, an IPv4 address written as IPv6
   is dotted decimal) and one token variable, together. A relay may serve several envs; a token variable is usable
   only with the relays it was paired with, and an env only with its own grants. The section is optional and
   unreleased, so the store version stays `1`; rotation re-signs it and `trust export --for-ci` copies it.
   It is granted with `flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`, interactive like `trust add system1`; the
   owner is shown the whole plan, and nothing is written if the store changed while they confirmed.
3. **Granting vets the entry.**
   - The env must be trusted and not production.
   - The relay must not be on a production host (every production origin, and every production env with its origins,
     compared with IPv6-mapped forms as dotted IPv4) and must not be the origin of any trusted env, so the app and its
     relay never share an origin. `trust add env` refuses an origin that is a granted relay.
   - Plain `http` or `ws` is accepted only for a loopback or private-network host.
   - The token variable must be an exact upper-case name that no System 1 key and no profile variable of the store
     uses, compared without case. `trust add system1` and `trust add profile` refuse a name a grant uses.
4. **Narrowing.** The repo can only choose among the grants. `effectiveConfig` turns Tapflow off, with a reason on
   `trustView.tapflowRefused`, when there is no section, no grant for the repo's relay, no grant that pairs that relay
   with the repo's `tokenEnv`, the relay is on a production host or an env origin, or the variable is used by System 1
   or a profile. Otherwise `tapflow.allowedEnvs` keeps the envs that have a matching grant, are in the config, were
   accepted by the store and are classed `local` or `shared`; each dropped env is one warning.
5. **Provenance and a frozen snapshot.** `narrowTapflow` returns a deep-frozen block and records it. `resolveTapflow(cfg,
   env)` accepts only a block it recorded, so a caller that copies an effective config and swaps the block is
   refused, and it re-reads every value from that frozen block only, so nothing changed afterwards can reach it.
6. **No `target.scope`.** Other origins a run reaches are intersected with the repo's `target.scope` (ADR 0024 section 3).
   Tapflow honours only the owner's grant: the relay is not a page origin of the env, and a scope list would add a
   second way to say the same thing. Revisit if scope grows beyond page origins.
7. **Verdict (runner).** The status comes from the exit code and the JUnit file and from nothing else. Exit `0` with a
   readable JUnit that holds at least one testcase and no failure or error element is `passed`. Exit `0` with a
   failure or error element is `failed`. Exit `0` with an unreadable JUnit, or with zero testcases, is `error`: a run
   that proved nothing is never a pass. Exit `1` is a product failure, `failed`. Exit `2`, and any other exit, is
   `error`. Output text and screenshots are evidence and are never parsed for a verdict. No model is asked.
8. **Process rules (runner).** Start `tapflow` with `spawn` and an argv array, never a shell. Do not use `--`: Tapflow's
   CLI parser (`cac`) does not treat arguments after `--` as positional. The schema's rejection of a leading `-` in
   `device`, `build.path` and `flows` is what keeps a value from reading as an option. Build the child's environment from
   an allowlist the caller writes, never from a copy of `process.env`. Read the token only where it is used, with
   `readTokenEnv(name, process.env)` from core (an own-property check); never put it in argv, a log, a result or
   evidence, and redact it from the child's stdout, stderr and the JUnit file before they are stored. Use only the
   canonical `relayUrl` that `resolveTapflow` returns.
9. **File rules (runner).** `resolveTapflow` returns `build.path` as a real path of a regular file inside the config's
   directory (links are followed only while they stay inside; a dangling link, a link as the file and a directory are
   refused). The file can change after that check, so the runner opens it with `O_NOFOLLOW`, then `fstat`s the
   descriptor to confirm a regular file before it reads. It returns `flows` as written; the runner `realpath`s every
   expanded match and refuses one outside the config's directory.
10. **Network rules (runner).** Any `fetch` or HTTP call to the relay uses `redirect: 'error'` and never follows a
    redirect to another origin.

## Options considered

- **Env `callOrigins` for the relay** (the first draft): reuses `trust add origin`, but grants page requests with
  cookies, does not bind a token variable and mixes two meanings. Rejected after review.
- **Independent lists of relays, token variables and envs** (the second draft): a token variable granted for one relay
  could be sent to another. Replaced by tuples.
- **A model judges the run from screenshots**: refused by ADR 0004.
- **Trust a relay because its address is private**: refused; a LAN host can still be another team's machine.

## Consequences

Easier: the owner states once which relay, which token variable and which envs; the repo cannot widen them; the verdict
is reproducible from the exit code and JUnit.

Harder: a new store section and one more `trust` command; a relay whose address changes needs a new grant; the verdict
is only as good as Tapflow's own checks.

Revisit when: Tapflow marks `flow run` stable, a second service of this kind appears (a shared "external service"
section would then pay off), or Tapflow reports a result that exit codes and JUnit cannot express.
