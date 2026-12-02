---
type: ADR
id: "0045"
title: "Releases are published to npm as @flowctl/core, @flowctl/cli and @flowctl/mcp, with trusted publishing; GitHub Release tarballs stay"
status: accepted
date: 2026-12-02
---

## Context

ADR 0031 kept flowctl off npm: a release was only a GitHub Release with the three tarballs. Installing therefore
meant a long release URL, `npx flowctl` did not work, and a developer searching npm could not find flowctl. The
owner decided on 2026-12-02 to publish to npm. The `@flowctl` scope was free.

## Decision

- Every release publishes `@flowctl/core`, `@flowctl/cli` and `@flowctl/mcp` to npm, at the release version, from
  the Release workflow. `scripts/pack-release.mjs` packs a second set of the same packages into `release/npm/` whose
  dependencies on each other are that exact version instead of a release URL; it smoke-tests both sets.
- The `npm` job publishes with npm trusted publishing (GitHub OIDC, `id-token: write`) and provenance; no npm
  token is stored. It runs only after the release job packed and tested the tarballs, publishes core first, and
  skips a version that is already on npm, so a re-run and a first manual publish are safe.
- `@flowctl/mcp` carries `mcpName: io.github.connext-solutions/flowctl`, and `server.json` lists the npm package
  next to the MCP bundle (ADR 0044). The MCP Registry job runs after the npm job, because the registry checks that
  the package exists and names the server.
- The GitHub Release keeps its tarballs and bundle; the private overlay may keep pinning them by URL.

This supersedes ADR 0031's "no npm registry"; its tarball format and release checks remain.

## Options considered

- **Stay on GitHub Release tarballs only.** Rejected: the install friction and the lack of discovery were the main
  reasons new users stopped before a first run.
- **Publish with an npm token in a GitHub environment.** Rejected: trusted publishing removes the long-lived secret,
  and npm no longer issues classic tokens.
- **An unscoped `flowctl` package.** Not possible: the name is taken on npm.

## Consequences

- Easier: `npm install -D @flowctl/cli`, `npx flowctl`, `npx -y @flowctl/mcp --config <file>`; flowctl shows up
  in npm search, and each version carries a provenance statement linking it to this repository and workflow.
- Harder: npm needs a one-time setup by the owner: the `flowctl` npm organisation, a first publish (trusted
  publishing can only be configured on a package that exists), and a trusted publisher per package pointing at
  `connext-solutions/flowctl`, workflow `release.yml`.
- Revisit when: npm allows a trusted publisher per scope, or the packages split or merge.
