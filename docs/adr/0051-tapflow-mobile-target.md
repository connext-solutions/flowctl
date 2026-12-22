---
type: ADR
id: "0051"
title: "Tapflow mobile target: the verdict is Tapflow's exit code and JUnit, and the relay is an origin the trust store must allow"
status: proposed
date: 2026-12-22
---

## Context

Tapflow (https://www.tapflow.dev) is a self-hosted service that streams iOS and Android simulators. A relay, by
default `http://host:4000`, takes an uploaded build, and `tapflow flow run` drives a device through flow files.
flowctl is asked to run mobile flows through it so a team can test its mobile apps with the same guards as the web.

Three facts shape the design:

- A flowctl verdict comes only from deterministic checks, never from a model (invariant 1, ADR 0004). Tapflow has its
  own runner, which reports through an exit code and a JUnit file.
- The relay is a network origin that receives the build and the run's data. For a relay this is normally a private or
  LAN address, plain `http`, and not an origin the web guards know.
- `tapflow flow run` is marked Experimental upstream. Its flags and output may change.

## Decision

1. **Verdict.** The status of a Tapflow run is mapped from the Tapflow exit code and the JUnit file, and from nothing
   else. Exit `0` is `passed`. Exit `1` is a product failure, `failed`. Exit `2` is an environment failure (relay
   unreachable, no device, bad build), `error`. Any other exit, or an exit `0` with no readable JUnit, is `error`.
   Output text and screenshots are evidence and are never parsed for a verdict. No model is asked.
2. **Config.** An optional `tapflow` block in `flowctl.config.yaml`, strict like `system1`: `relayUrl`
   (`ws`, `wss`, `http` or `https`, no user or password), `tokenEnv` (the NAME of an environment variable, never the
   token), `device`, `build` (`path` and `platform`), `flows` (globs relative to the config), `allowedEnvs`
   (default `local` and `staging`).
3. **Trust.** The relay origin must be in the `callOrigins` of the env the run uses, which the owner adds with the
   existing `flowctl trust add origin <env> call <origin>`. A private or LAN host is normal for a relay but is still
   never implied: it must be listed. `ws` and `wss` are compared as `http` and `https`. The repo config may only
   narrow: `allowedEnvs` keeps the envs the store classes `local` or `shared` and whose `callOrigins` list the relay,
   and every dropped env is reported as a warning. No new store section and no new `trust` command are added.
4. **Token.** The config holds the variable name only. The consumer reads the value from the process environment at
   the point of use and never writes it to a result, a log or a trace.
5. **Experimental.** The runner is isolated in its own package so a change in `tapflow flow run` stays in one place,
   and the docs say it is experimental.

## Options considered

- **A `tapflow` section in the trust store** (like `system1`): the owner states relay hosts and token names. Stronger
  separation, but a new signed section, schema, command and migration for a first slice. Rejected for now; the
  `callOrigins` rule already makes the relay an explicit owner decision.
- **Let a model judge the run from screenshots**: refused by ADR 0004.
- **Trust the relay because it is on a private network**: refused; a LAN host can still be another team's machine.

## Consequences

Easier: no new trust surface; `trust add origin` already shows the owner the origin before they sign it; the verdict
is reproducible from the exit code and JUnit.

Harder: the owner grants the relay per env; a relay whose address changes needs a new grant; the verdict is only as
good as Tapflow's own checks.

Revisit when: Tapflow marks `flow run` stable, a second relay-like service appears (then a store section pays off),
or Tapflow reports a result that exit codes and JUnit cannot express.
