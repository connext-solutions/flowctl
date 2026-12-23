---
type: ADR
id: "0052"
title: "@flowctl/tapflow is the fourth npm package, published between core and cli, with a registry preflight"
status: proposed
date: 2026-12-23
---

## Context

ADR 0045 publishes `@flowctl/core`, `@flowctl/cli` and `@flowctl/mcp` to npm from the Release workflow, with
trusted publishing, and skips a version that is already on npm. `@flowctl/cli` now depends on `@flowctl/tapflow`
(ADR 0051), so a release that omits it would publish a CLI whose dependency cannot be installed.

npm trusted publishing can only be configured on a package that already exists. A new package therefore needs a
manual first publish and a trusted publisher setting before the workflow can publish it. Without a check, the
Release workflow finds this out at the publish step, after it has already published the packages before it in the
loop, which leaves a half-released set.

## Decision

- `@flowctl/tapflow` is published with every release as the fourth package. The order is `core`, `tapflow`, `cli`,
  `mcp`: each package is published after the packages it depends on. `scripts/release-manifest.mjs` (`RELEASED`),
  `scripts/pack-release.mjs` and the Release workflow all use this order. The GitHub Release also carries its
  tarball, as for the other packages (ADR 0031).
- The package list in the `npm` job is one variable, `PACKAGES`, read by both the preflight step and the publish
  loop, so the two cannot drift. A test in `scripts/release-manifest.test.mjs` compares it with `RELEASED`.
- A preflight step runs before the first publish. For every package it runs `npm view "@flowctl/<name>" name` and
  fails with a message that names the package and says what to do: publish it once by hand and set the trusted
  publisher. Nothing is published when any package is missing.
- Setting up a new package, once, by a scope owner: publish the first version by hand from the release tarball
  (`npm publish --access public` on `release/npm/flowctl-<name>-<version>.tgz`, logged in with an account that owns
  the `@flowctl` scope); then, in the package's settings on npmjs.com, add a trusted publisher for the repository
  `connext-solutions/flowctl` and the workflow `release.yml`. The next release publishes it through the workflow.
- Recovery from a half-released set: re-run the failed jobs of the same tag. The publish loop skips every version
  that is already on npm, so only the missing packages are published. Never move or re-create the tag, and never
  bump the version to hide a gap. The MCP Registry job runs after the `npm` job and needs no separate action.

This extends ADR 0045; it does not change it. The trusted-publishing, provenance and skip-existing rules there still
apply to all four packages.

## Options considered

- **Bundle `@flowctl/tapflow` into `@flowctl/cli`.** Rejected: the package is a documented library with its own
  tests and README, and a second package keeps the CLI's own code and the Tapflow driver apart (ADR 0051).
- **Publish it from a separate workflow.** Rejected: the CLI release would depend on a second run finishing first.
- **Skip the preflight and rely on the publish step failing.** Rejected: it fails after earlier packages were
  published, which is the half-released state the preflight prevents.
- **Create the package with a token on the first release.** Rejected for the reason ADR 0045 gives: no long-lived
  npm token is stored.

## Consequences

- Easier: a release cannot start publishing while a package is missing from npm, and the message says what to do.
- Harder: each new published package needs the one-time manual setup above before its first release; the preflight
  turns a forgotten setup into an early, clear failure instead of a late one.
- The preflight checks existence only. It does not check the trusted-publisher setting, because npm offers no
  read-only check for it. A missing or wrong publisher fails at the publish step, after `core` (and any package
  before the failing one) is already published. Recovery: fix the setting on npmjs.com and re-run the failed jobs of
  the same tag; the loop skips every version already on npm, so this is safe.
- The GitHub Release job runs before the `npm` job. When the preflight fails, the GitHub Release already exists, and a
  re-run of the failed jobs does not redo it.
- For the manual first publish, use the npm tarball set: `release/npm/` of the Release run (artifact `npm-tarballs`,
  kept for 7 days), or build it locally with `node scripts/pack-release.mjs --version <version> --out <dir>` and use
  `<dir>/npm/flowctl-<name>-<version>.tgz`. The GitHub Release tarballs depend on each other by URL and are not for npm.
- A `PACKAGES` change must change `RELEASED` too, or the release test fails.
- Revisit when: npm allows trusted publishing for a package that does not exist yet, or a package is split or merged.
