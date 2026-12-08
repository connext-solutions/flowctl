---
type: ADR
id: "0049"
title: "The first CI slice builds the signed layout only: trust export --for-ci, trust verify-bundle --install and --ci-pin"
status: accepted
date: 2026-12-03
---

## Context

ADR 0025 (Amendment 2026-11-02) specifies how a CI runner uses a store the owner provisioned: `trust export --for-ci`,
`trust verify-bundle`, a per-run `--ci-pin`, two layouts (`uid`, `signed`), `trust ci` and more. Built whole, it is
one very large change on trust code. This ADR records what the first slice builds and what it refuses on purpose, so
a reader knows which part of ADR 0025 the code implements. It changes nothing ADR 0025 decides.

## Decision

- **Built:** `flowctl trust export --for-ci <dir> --layout signed --runner-root <source>=<runner>... [--expires <days>]`,
  `flowctl trust verify-bundle <dir> --owner-fingerprint <hex> --expect-layout signed [--min-seq <n>] [--install]`, the
  global `--ci-pin <fingerprint>:signed`, the `ci` store section, the `export` log line and `exportSeq`, as ADR 0025
  amendment sections 1, 5 and 7 specify them.
- **Refused, not faked:** `--layout uid` ends `layout_invalid` ("not built yet"); `--store-dir`, `--keep-root`,
  `--force-new` and a second `--runner-root` for one project are not options. A source store with a non-empty
  `destructiveConfirm` or `handWritten` section is not exported (`trust_entry_invalid`), because no code verifies
  those sections yet and a bundle must never carry an entry that no check covers.
- **Typed phrase.** The export prints what `signed` protects and what it does not (amendment section 2) and asks for
  the phrase `signed bundles protect delivery only`, then a nonce, then the owner passphrase, all on `/dev/tty`.
  Usage refusals (layout, `--expires`, runner roots, a non-empty bundle directory) come before any prompt.
- **`--ci-pin` is checked in `requireTrust` and `requireStore`.** Every guarded caller that passes no pin, the MCP
  server included, ends `ci_pin_missing` on a `ci` store. The MCP server therefore cannot use a `ci` store until a pin
  reaches it (a follow-up, listed in amendment 2026-11-02 as open).
- **`verify-bundle` reads no config.** A runner installs its store before it has a project to read. It exits 2 for a
  missing or malformed option and 3 for a refusal of the bundle.
- **Exit codes.** `USAGE_KINDS` in core lists the kinds that exit 2: `passphrase_too_short`, `layout_invalid`,
  `runner_root_invalid`, `export_root_outside_project`, `bundle_dir_not_empty`, `expires_invalid`, `ci_pin_invalid`.
  Every other trust kind exits 3.
- **Not built, still ADR 0025:** `trust ci` (`--enforce-classification`, `--off`) on the owner's own store, the `uid`
  layout with its default store `D`, `marker` and writability checks (amendment section 3), ledger ids (section 4),
  and `--ci-pin` for MCP.

## Options considered

- **Build `uid` and `signed` together.** Rejected: the `uid` checks need a root-owned runner to test, and a half-built
  `uid` layout would look protected when it is not.
- **Export a source store that has `destructiveConfirm` entries and leave them unchecked.** Rejected: the bundle
  would carry power-granting entries no verifier checks.
- **Let a missing `--ci-pin` pass with a warning.** Rejected: ADR 0025 says the pin is what refuses a store an attacker
  made without a `ci` section.

## Consequences

**Easier:** a hosted runner can use an owner-provisioned store with the delivery guarantees of the `signed` layout.

**Harder:** `signed` does not protect against code running as the job user; the owner reads that on the export screen
and in `docs/ci.md`. A source store with destructive confirmations cannot be exported yet.

**Revisit when:** the `uid` layout, `trust ci` or MCP pins are built.
