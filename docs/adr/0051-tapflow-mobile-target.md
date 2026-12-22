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
runner package and are not implemented here. The status stays `proposed` until the runner lands. The store section was
never released in an earlier shape, so no migration exists and an older pre-release shape is not supported.

1. **Config.** An optional `tapflow` block in `flowctl.config.yaml`, strict like `system1`. Every string is length-capped
   first, so oversized input is rejected before any other check.
   - `relayUrl`: `ws`, `wss`, `http` or `https`; host and optional port only (no user, password, path, query, hash,
     backslash, whitespace, hidden character or port 0; at most 256 characters). Refused hosts: an empty or `-` label,
     `0.0.0.0/8`, `169.254.0.0/16`, multicast and reserved `224.0.0.0/3`, `[::]`, any IPv6 literal that embeds an IPv4
     address (`[::a00:5]`), NAT64 `64:ff9b::/96`, 6to4 `2002::/16`, SIIT `::ffff:0:0:0/96`, link-local `fe80::/10`, unique-
     local `fc00::/7` and multicast `ff00::/8`. Only `[::1]` of the `::` forms stays. An IPv4-mapped literal
     (`[::ffff:a00:5]`) is rewritten to dotted IPv4 and compared as IPv4.
   - `tokenEnv`: `/^[A-Z][A-Z0-9_]{0,127}$/`, which also keeps every object-prototype key out.
   - `device`: `/^[A-Za-z0-9][A-Za-z0-9._ :()-]{0,127}$/`, so it never starts with `-`.
   - `build`: `path` and `platform` (`ios` or `android`). The path is relative to the config and ends in `.app.zip`,
     `.tar.gz`, `.tgz` or `.apk` (not `.ipa`: Tapflow refuses device builds). No segment starts with a dot, so `.env`,
     `.git/config` and `.ssh` are out; no `..`, wildcard, absolute path, backslash, drive letter or leading `-`, none of
     `{ } [ ] ( ) ! : " < > |`, and no segment ends in `.` or a space.
   - `flows`: at most 64 globs with the same rules, except that `*` and `?` are allowed inside a name and `**` is
     allowed only as a whole segment (at most twice; `a**b` is refused). No segment starts with a dot, with one
     exception: the first segment may be exactly `.tapflow` or `.maestro`, the folders those tools use. `.env*`,
     `.aws/*`, `.git/x.yaml` and `a/.hidden/x.yaml` stay out. The last segment is a `.yaml` or `.yml` file name, so
     `*`, `**` and `*.*` are refused. A wildcard never matches a dot-leading name, so `.tapflow` is reached only when
     written out.
   - Every path, glob and the device name must be free of control, format (zero-width, bidi), line and paragraph
     separator characters, private-use, unassigned and default-ignorable code points (variation selectors, tag characters),
     and any space but U+0020 (one shared character class, also used to escape terminal output). Paths and globs are
     normalised to NFC after the length cap; the relay URL is refused, not normalised, when it holds such a character or
     is not NFC. Every list entry is length-capped before it is inspected: `allowedEnvs` entries and `flows` globs are
     checked one by one under their own caps.
   - `allowedEnvs`: at most 16 env names (default `local` and `staging`).
2. **Grants are tuples.** A new owner-signed scalar section `tapflow` in `trust.json` holds
   `grants: [{ envName, origin, tokenEnv }]`. The field is `envName` because `scripts/env-reads.mjs` flags an `env` key
   in a schema object as a new environment input. A grant is one env, one exact `http` or `https` relay origin (`ws`
   and `wss` are stored as those; default ports dropped; host lowercase without a trailing dot) and one token variable,
   together. A relay may serve several envs; a token variable is usable only with the relays it was paired with, and
   may be granted to several relays, among which the repo picks; an env is usable only with its own grants. The section
   is optional, so the store version stays `1`; rotation re-signs it and `trust export --for-ci` copies it. It is granted
   with `flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`, interactive like `trust add system1`: the terminal is
   opened before anything else is checked, the owner is shown the whole plan, and nothing is written if the store changed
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
   - The token variable must be an exact upper-case name that no System 1 key and no profile variable of the store
     uses, compared without case. `trust add system1` and `trust add profile` refuse a name a grant uses. A name
     that looks like the credential of another service (`*_TOKEN`, `*_API_KEY`, `*_SECRET`, `*_SECRET_KEY`,
     `*_PASSWORD`, `AWS_*`, `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `DATABASE_URL`, `SSH_AUTH_SOCK`,
     `NODE_AUTH_TOKEN`) is refused unless it starts with `TAPFLOW_`; the message asks for a dedicated `TAPFLOW_*`
     variable. The confirmation screen still warns for other well-known secret names. `addTapflow` refuses a call
     without the plan the owner was shown.
   - The relay origin also differs from every visit and call origin of every trusted env, and `trust add origin`
     refuses an origin that equals a grant.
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
7. **Verdict (runner).** The status comes from the exit code and the JUnit file and from nothing else. Exit `0` with a
   readable JUnit that holds at least one testcase and no failure or error element is `passed`. Exit `0` with a
   failure or error element is `failed`. Exit `0` with an unreadable JUnit, or with zero testcases, is `error`: a run
   that proved nothing is never a pass. Exit `1` is a product failure, `failed`. Exit `2`, and any other exit, is
   `error`. Output text and screenshots are evidence and are never parsed for a verdict. No model is asked.
8. **Process rules (runner).** Start `tapflow` with `spawn` and an argv array, never a shell. Do not use `--`: Tapflow's
   CLI parser (`cac`) does not treat arguments after `--` as positional. Build the child's environment from an
   allowlist the caller writes, never from a copy of `process.env`. Read the token only where it is used, with
   `readTokenEnv(name, process.env)` from core (an own-property check that also returns nothing for a value with a
   control character, so a CR or LF cannot reach a header or handshake); never put it in argv, a log, a result or
   evidence, and redact it from the child's stdout, stderr and the JUnit file before they are stored. Use only the
   canonical `relayUrl` that `resolveTapflow` returns.
9. **File rules (runner).** The schema's checks are necessary but not sufficient.
   - `build.path` is the real path of the file if it exists, otherwise a lexically contained path under the real config
     directory. Links are followed only while they stay inside and reach no dot-leading segment; a dangling link, a link
     or directory as the file, and a file used as a directory are refused. The runner opens the file with `O_NOFOLLOW`,
     `fstat`s the descriptor (a regular file, a size cap, `nlink` of 1: a hard link is not detected earlier) and
     `realpath`s the descriptor again to confirm it is still inside the directory.
   - `openContained` (core) and `matchFlows` (core) implement the two checks below; the runner calls them. Walking
     is capped at 10 000 directories and 500 matches, and a larger tree is a typed `ConfigError`.
   - `flows` come back as written. The runner expands them with `followSymbolicLinks: false` and `dot: false`,
     applies the schema's checks (`.yaml` or `.yml`, no dot segment) to every match, `realpath`s each match and refuses
     one outside the directory, and passes absolute real paths (or prefixes `./`) so no argv element starts with `-`;
     it refuses any argv element that does.
10. **Network rules (runner).** Any `fetch` or HTTP call to the relay uses `redirect: 'error'` and never follows a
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
