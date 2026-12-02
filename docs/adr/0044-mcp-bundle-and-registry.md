---
type: ADR
id: "0044"
title: "Each release also ships an MCP bundle and publishes it to the official MCP Registry with GitHub OIDC"
status: accepted
date: 2026-12-02
---

## Context

The official MCP Registry (registry.modelcontextprotocol.io) is where MCP clients and directories look up servers;
PulseMCP and other directories copy from it. It lists a local server only through a package type it can verify:
npm, PyPI, NuGet, Cargo, a container image, or an MCPB bundle hosted on a GitHub or GitLab release. flowctl
releases are GitHub Release tarballs and do not use npm (ADR 0031), so none of the release files qualified.

An MCPB bundle is a zip with a `manifest.json` (spec 0.3) and the server with its dependencies. Clients that support
it install the server from one file and ask the user for the settings the manifest declares.

## Decision

- Every release also carries `flowctl-mcp-<version>.mcpb` and `server.json`. `scripts/pack-mcpb.mjs` installs the
  core and mcp tarballs of that release with production dependencies only and no install scripts, runs the bundled
  server with `--help`, and zips it with a manifest that starts `dist/bin.js --config <user-chosen file>`. The only
  other setting is an optional, sensitive System 1 key passed as `TYPESAFE_API_KEY`.
- `server.json` names the server `io.github.connext-solutions/flowctl` and points at the bundle by its release URL
  and SHA-256, which clients check before installing.
- The Release workflow publishes `server.json` in a second job that needs the first one, so only a tag on `main`
  whose release was packed and smoke-tested reaches the registry. It signs in with GitHub OIDC (`id-token: write`):
  no registry token is stored anywhere. `mcp-publisher` is pinned to a release and its SHA-256 is checked before it
  runs (the repository allows only GitHub-owned actions, so the Sigstore installer action is not used).
- ADR 0031 still holds: npm is not used, and the tarballs stay the install path for the CLI and the overlay.

## Options considered

- **Publish to npm.** Rejected again: ADR 0031's reasons stand, and the registry does not need it.
- **A container image.** Rejected: the server drives a local browser with the user's saved sessions and trust store,
  which an image would have to mount; a bundle runs next to them.
- **Publish by hand with `mcp-publisher login github`.** Rejected: it needs a person and a token each release, and a
  token for the organisation namespace can overwrite any server under it.

## Consequences

- Easier: flowctl appears in the MCP Registry and the directories that copy it; clients with MCPB support install the
  server from one file.
- Harder: the bundle is about 9 MB (mostly Playwright without browsers); the user still installs Chromium
  (`npx playwright install chromium`) and runs `flowctl trust init` and `flowctl login` in a terminal, which the
  manifest's long description says. The bundle lists macOS and Linux only, as the trust anchor needs the keychain or
  the Secret Service.
- Revisit when: the registry accepts GitHub Release tarballs, or the MCPB spec changes how Node servers declare
  their runtime.
