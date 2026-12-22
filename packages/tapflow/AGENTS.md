# AGENTS.md — packages/tapflow

Read the root [AGENTS.md](../../AGENTS.md) first. This package drives [Tapflow](https://www.tapflow.dev) so
flowctl can test mobile apps: upload a build, run Tapflow flow files headless, read the JUnit report.

- **Standalone.** No dependency on `@flowctl/core` (`PACKAGE_DEPS` is empty); the CLI wires the two. Options are
  plain values; config and trust live in core.
- **Tapflow's flow files are not flowctl flows.** flowctl never parses them. The verdict comes from Tapflow's
  exit code and its JUnit report (`summarize`); a missing or unreadable report is recorded as unavailable and
  never turned into a pass or a failure of its own.
- **The token is a secret.** It travels only in the `Authorization` header (upload) and the `TAPFLOW_TOKEN`
  environment variable of the child (run), never in argv, a URL, an error or a tail of output; `redact` masks
  it everywhere text from the network or the child is kept.
- **No environment reads.** `src/` never touches `process.env` (the env-input gate would fail): the caller
  passes the base `env` for the child.
- **Argv shape.** Options as `--name=value`, flow files last as plain positionals, no bare `--` (Tapflow's
  parser, cac, would not read flows after it). `assertOptions` rejects flow paths starting with `-`.
- **No shell, own process group.** `tapflow` is spawned with `shell: false`, `detached: true`; timeout and
  abort kill the group (SIGTERM, then SIGKILL after `killGraceMs`). Timeouts use `AbortSignal.timeout`, not
  timers, so the sleep gate stays untouched.
- **Parsing untrusted XML.** `parseJunit` is a bounded linear scanner that refuses DOCTYPE and entity
  declarations. Keep it that way; do not add an XML library without an ADR.
- **Tests** use a fake HTTP relay (`upload.test.ts`), an injected `spawnImpl`, and one fake `tapflow`
  executable (`test/fake-tapflow.ts`). No real Tapflow, simulator or network.

## Repo-map row (for the root AGENTS.md, added by the CLI change)

| `packages/tapflow` (`@flowctl/tapflow`, no bin) | `uploadBuild`, `runFlows`, `childEnv`, `parseJunit`, `summarize` for Tapflow mobile runs | `src/index.ts` | nothing (npm deps: none) |
