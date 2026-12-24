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

Decisions 1 to 6 are implemented in `core` and the CLI. Decisions 7 to 10 are implemented in the `@flowctl/tapflow`
package and wired in the CLI by `flowctl mobile upload` and `flowctl mobile run`. The status stays `proposed`: the owner
decides when it becomes `active`. Verified once (December 2026, Tapflow 0.37.0, a local relay and an iOS simulator, one
flow with a `launchApp` step): `classname` was exactly the flow path flowctl passed, the build id was a whole number, and
the run passed with exit 0. Still not verified: Android, a remote relay, a failing flow through flowctl, `--parallel`
and other Tapflow versions, so the rest of the report shape and the exit codes rest on Tapflow's source and
documentation, and `tapflow flow run` is experimental upstream. The store section was
never released in an earlier shape, so no migration exists and an older pre-release shape is not supported.

1. **Config.** An optional `tapflow` block in `flowctl.config.yaml`, strict like `system1`. Every string is length-capped
   first, so oversized input is rejected before any other check.
   - `relayUrl`: `ws`, `wss`, `http` or `https`; host and optional port only (no user, password, path, query, hash,
     backslash, whitespace, hidden character or port 0; at most 256 characters). Refused hosts: an empty or `-` label,
     `0.0.0.0/8`, `169.254.0.0/16`, multicast and reserved `224.0.0.0/3`, `[::]`, any IPv6 literal that embeds an IPv4
     address (`[::a00:5]`), NAT64 `64:ff9b::/96`, 6to4 `2002::/16`, SIIT `::ffff:0:0:0/96`, link-local `fe80::/10`, unique-
     local `fc00::/7`, multicast `ff00::/8`, site-local `fec0::/10`, discard `100::/64`, Teredo `2001::/32` and
     documentation `2001:db8::/32`. Only `[::1]` of the `::` forms stays. An IPv4-mapped literal
     (`[::ffff:a00:5]`) is rewritten to dotted IPv4 and compared as IPv4.
   - `tokenEnv`: `/^TAPFLOW_[A-Z0-9_]{1,119}$/`: the prefix is required (an allowlist, so a variable of another service can never be named), and the shape keeps every object-prototype key out.
   - `device`: `/^[A-Za-z0-9][A-Za-z0-9._ :()-]{0,127}$/`, so it never starts with `-`.
   - `build`: `path` and `platform` (`ios` or `android`). The path is relative to the config and ends in `.app.zip`,
     `.tar.gz`, `.tgz` or `.apk` (not `.ipa`: Tapflow refuses device builds). No segment starts with a dot, so `.env`,
     `.git/config` and `.ssh` are out; no `..`, wildcard, absolute path, backslash, drive letter or leading `-`, none of
     `{ } [ ] ( ) ! : " < > |`, and no segment ends in `.` or a space.
   - `flows`: at most 64 globs with the same rules, except that `*` is allowed inside a name (at most 3 per name; `?` is
     refused) and `**` is allowed only as a whole segment (at most twice; `a**b` is refused). No segment starts with a dot, with one
     exception: the first segment may be exactly `.tapflow` or `.maestro`, the folders those tools use. `.env*`,
     `.aws/*`, `.git/x.yaml` and `a/.hidden/x.yaml` stay out. The last segment is a `.yaml` or `.yml` file name, so
     `*`, `**` and `*.*` are refused. A wildcard never matches a dot-leading name, so `.tapflow` is reached only when
     written out.
   - Every path, glob and the device name must be free of control, format (zero-width, bidi), line and paragraph
     separator characters, private-use, unassigned and default-ignorable code points (variation selectors, tag characters),
     and any space but U+0020 (one shared character class, also used to escape terminal output). Paths and globs are
     normalised to NFC after the length cap; the relay URL is refused, not normalised, when it holds such a character or
     is not NFC. `allowedEnvs` entries are capped at 64 characters by the same step that checks their shape.
   - `allowedEnvs`: at most 16 env names (default `local` and `staging`).
2. **Grants are tuples.** A new owner-signed scalar section `tapflow` in `trust.json` holds
   `grants: [{ envName, origin, tokenEnv }]`. The field is `envName` because `scripts/env-reads.mjs` flags an `env` key
   in a schema object as a new environment input. A grant is one env, one exact `http` or `https` relay origin (`ws`
   and `wss` are stored as those; default ports dropped; host lowercase without a trailing dot) and one token variable,
   together. A relay may serve several envs; a token variable is usable only with the relays it was paired with, and
   may be granted to several relays, among which the repo picks; an env is usable only with its own grants. The section
   is optional, so the store version stays `1`; rotation re-signs it and `trust export --for-ci` copies it. It is granted
   with `flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`, interactive like `trust add system1`: every command marked
   `interactive` in `COMMANDS` (all `trust add *`, `trust key *`, `trust hook`, `trust revoke *`, `trust export`,
   `trust init`) first runs the pure option checks that need no config, store or file (`precheck.ts`: the
   `trust add destructive` modes, `trust key new|add` options, `trust export` `--for-ci`, layout and expiry; each a
   usage error, exit 2, with or without a terminal), then requires a terminal, and only then reads
   the config or the store, so a piped caller learns nothing about the store. The owner is shown the grant as
   canonical data (never the text as typed), the owner is shown the whole plan, and nothing is written if the store changed
   while they confirmed (`addTapflow` requires the plan that was shown).
3. **Granting vets the entry.**
   - The env must be trusted and classed `local` or `shared`.
   - The relay must not be on a production host (every production origin, and every production env with its origins,
     compared after canonicalising: trailing dot, default port and IPv4-mapped IPv6 forms), and its canonical origin
     must not equal the canonical origin of any trusted env, so the app and its relay never share an origin. `trust add
     env` refuses an origin that is a granted relay, compared the same way.
   - Plain `http` or `ws` is accepted only for a private host: a loopback name or an IPv4 literal in `127.0.0.0/8`,
     `10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`, or `[::1]`. A name such as `mac.local` is not private; reach
     it with `https` or `wss`.
   - The token variable must start with `TAPFLOW_` (upper-case letters, digits and `_` after it) and no System 1 key and no profile variable of the store
     uses, compared without case. `trust add system1` and `trust add profile` refuse a name a grant uses. Any other name is refused, so a variable another service uses (`GITHUB_TOKEN`, `AWS_*`) can never be sent to a relay.
     `narrowTapflow` also refuses at use time a grant whose variable lacks the prefix and tells the owner to re-grant.
     `addTapflow` refuses a call
     without the plan the owner was shown.
   - The relay origin also differs from every visit and call origin of every trusted env, and `trust add origin` and
     `trust add env` refuse an origin that equals a grant. Origins compare by a key that writes every loopback host
     (`localhost`, `localhost.`, `*.localhost`, `localhost.localdomain`, `127.0.0.0/8`, `[::1]`) as one (a DNS name that
     resolves to loopback and the machine's own LAN address are not collapsed); the port still counts and `ws`/`http`, `wss`/`https`
     are one scheme each. The relay is also refused when it is a System 1 host or a profile `loginOrigins` entry of the store. `flowctl trust
     revoke tapflow <env> <relay>` removes the grants of an env at a relay; it reads no repo config, so a broken
     `flowctl.config.yaml` cannot block it, and it binds both the grants shown and the section left. A CI bundle
     exported earlier keeps the revoked grant until it expires (the export sequence does not change), as with every
     other revoke.
   - The confirmation screen and the nonce prompt show only the canonical grant (env, origin, token variable), never
     the text as typed.
4. **Narrowing.** The repo can only choose among the grants. `effectiveConfig` turns Tapflow off, with a reason on
   `trustView.tapflowRefused`, when there is no section, no grant for the repo's relay, no grant that pairs that relay
   with the repo's `tokenEnv`, the relay is on a production host or an env origin, or the variable is used by System 1
   or a profile. Otherwise `tapflow.allowedEnvs` keeps the envs that have a matching grant, are in the config, were
   accepted by the store and are classed `local` or `shared`; each dropped env is one warning.
5. **Provenance and a frozen copy.** `narrowTapflow` returns a deep-frozen copy of the block (the caller's config is not
   frozen) and records, apart from the config, the reason Tapflow is off and the config's directory.
   `resolveTapflow(cfg, env)` accepts only a block it made, so a caller that copies an effective config and swaps the
   block is refused; it reads every value from that copy and the refusal and directory from the record. Changing
   `cfg.root` or `cfg.trustView` afterwards changes nothing. A config cloned with `structuredClone` or JSON loses the
   block's identity and is refused.
6. **No `target.scope`.** Other origins a run reaches are intersected with the repo's `target.scope` (ADR 0024 section 3).
   Tapflow honours only the owner's grant: the relay is not a page origin of the env, and a scope list would add a
   second way to say the same thing. Revisit if scope grows beyond page origins.
Core ships the helpers for decisions 7 to 10: `tokenEnvState`, `readTokenEnv`, `openContained` and `matchFlows`. The
CLI uses them for what it reads itself (the token, the build file, the flow list); the Tapflow package re-confines every
path it is given and does not rely on them. The CLI calls `resolveTapflow` (through `mobileSettings`) and `tokenEnvState` in both commands, `openContained` in `mobile upload` and in `mobile run --upload`, and `matchFlows` in `mobile run`. Of the four helpers listed above only `tokenEnvState`, `openContained` and `matchFlows` are used; `readTokenEnv` is not called, because the CLI needs the reason an unusable token is refused, which only `tokenEnvState` gives.

7. **Verdict (runner; implemented in `mobile run`, which expects one passed testcase per flow file).** The status comes from the exit code and the JUnit file and from nothing else. Exit `0` with a
   readable JUnit that holds at least one testcase and no failure or error element is `passed`. Exit `0` with a
   failure or error element is `failed`. Exit `0` with an unreadable JUnit, or with zero testcases, is `error`: a run
   that proved nothing is never a pass. Exit `1` is a product failure, `failed`. Exit `2`, and any other exit, is
   `error`, with one exception: a failure or error that a readable report states is never hidden, so it makes the run `failed` even when Tapflow exited 2, timed out, or exited 130 or 143 on its own (an abort by the caller's own signal is `cancelled`). With `mobile run` every flow file also needs its own passed testcase, matched by `classname` only (`matchBy: 'classname'`), which must equal the flow path flowctl passed. A report in which any testcase has no `classname` is `error` on every run, with the hint "the report does not name every flow by its path (a testcase has no `classname`)". A report whose `classname` differs from the path is `error` too, with the hint "these flows have no passed testcase in the report: <paths>". Tapflow 0.37.0 is read to write the path as `classname`, but that is verified only against a fake: compare the values with `--artifacts` on the first run against a real relay. Output text and screenshots are evidence and are never parsed for a verdict. No model is asked.
8. **Process rules (runner; implemented: the token comes from `CliDeps.env`, which only `main` fills, and the child gets `childEnv` of it).** Start `tapflow` with `spawn` and an argv array, never a shell. Do not use `--`: Tapflow's
   CLI parser (`cac`) does not treat arguments after `--` as positional. Build the child's environment from an
   allowlist the caller writes, never from a copy of `process.env`. Read the token only where it is used, with
   `readTokenEnv(name, process.env)` from core, or `tokenEnvState` to tell an unset variable from an unusable one (it returns a reason such as `too short` or
   `contains whitespace`, with the rules of the Tapflow package's `isUsableToken`: 16 to 512 characters, no white space,
   separator, combining mark, control or format character) (an own-property check that also returns nothing for a value with a
   control character, so a CR or LF cannot reach a header or handshake); never put it in argv, a log, a result or
   evidence, and redact it from the child's stdout, stderr and the JUnit file before they are stored. Use only the
   canonical `relayUrl` that `resolveTapflow` returns.
9. **File rules (runner; implemented: `openContained` validates the build, `matchFlows` expands the flows, and `reportDir` is a `mkdtemp` directory under the real system temp directory).** The schema's checks are necessary but not sufficient.
   - `build.path` is the real path of the file if it exists, otherwise a lexically contained path under the real config
     directory. `resolveTapflow` refuses a link that leaves the directory or reaches a dot-leading segment. The CLI
     then opens the file with `openContained` (core): `O_NOFOLLOW` (refused where the system has none),
     `O_NONBLOCK`, `fstat` on the descriptor (a regular file, `nlink` of 1, a size cap), and a realpath of the path
     that is still inside the directory, has no dot-leading segment and names the same device and inode. Every
     file-system failure is a `ConfigError` with a path relative to the config directory.
   - `flows` come back as written. The CLI expands them with `matchFlows` (core): a segment-wise matcher that
     reads each directory once (`opendir`, entry and directory budgets: 100 000 entries, 10 000 directories, 10 000
     entries per directory, 200 files, the same bound as the package's `runFlows`, and 1 000 000 glob comparisons, each a typed `ConfigError`; all
     configurable), never follows or matches a symbolic link, never
     lets a wildcard match a dot-leading name, compares names in NFC (a decomposed name on disk matches the composed
     glob) but returns the real on-disk path, accepts only `.yaml` or `.yml` files, counts a file once by device and
     inode, and **skips** a match with any path segment starting with `-`. A glob that matches nothing is a
     `ConfigError` naming the glob; when `flows` is absent the CLI reports "no flows configured".
   - The package's `runFlows` takes `flowsRoot` = the real config root (`resolveTapflow().root`, a real path) and the
     absolute real paths `matchFlows` returns. The package refuses `.git` path components but allows `.tapflow` and
     `.maestro`. `reportDir` is a fresh empty directory per run that the CLI creates with `mkdtemp`. The matcher uses no regular
     expression built from config text (`*` is a linear two-pointer match). It returns absolute real paths, so no
     argv element starts with `-`; the runner still refuses any argv element that does.
10. **Network rules (runner; implemented in the package and used as is).** Any `fetch` or HTTP call to the relay uses `redirect: 'error'` and never follows a
    redirect to another origin. A relay given by hostname depends on TLS (`https` or `wss`); `redirect: 'error'` does
    not cover DNS rebinding, so a plain `http` relay is limited to private literals by decision 3.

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
