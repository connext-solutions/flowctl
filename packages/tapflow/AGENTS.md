# AGENTS.md — packages/tapflow

Read the root [AGENTS.md](../../AGENTS.md) first. This package drives [Tapflow](https://www.tapflow.dev) so
flowctl can test mobile apps: upload a build, run Tapflow flow files headless, read the JUnit report.

- **Standalone.** No dependency on `@flowctl/core` (`PACKAGE_DEPS` is empty); the CLI wires the two. Options are
  plain values; config and trust live in core.
- **Tapflow's flow files are not flowctl flows.** flowctl never parses them. The verdict comes from Tapflow's
  exit code and its JUnit report (`summarize`). A pass needs exit 0 and a readable report with at least one
  passed flow; a missing, unreadable, empty or skipped-only report with exit 0 is `error`, never `passed`.
  Failures stated anywhere in the report (also outside a testcase) make the run `failed`.
- **The token is a secret.** It travels only in the `Authorization` header (upload) and the `TAPFLOW_TOKEN`
  environment variable of the child (run), never in argv, a URL, an error or a tail of output; `redact` masks
  it everywhere text from the network or the child is kept.
- **No environment reads.** `src/` never touches `process.env` (the env-input gate would fail): the caller
  passes the base `env` for the child.
- **Argv shape.** Options as `--name=value`, flow files last as plain positionals, no bare `--` (Tapflow's
  parser, cac, would not read flows after it). `assertOptions` rejects flow paths starting with `-`.
- **No shell, own process group.** `tapflow` is spawned with `shell: false`, `detached: true`. The first of
  timeout and abort is the only recorded cause; it sends SIGTERM once and SIGKILL after `killGraceMs`; the
  group is killed again when the child exits and closes (reaps grandchildren). Timeouts use
  `AbortSignal.timeout`, not timers, so the sleep gate stays untouched. POSIX only (`unsupported_platform` on
  win32). A detached child outlives a dead caller unless `signal` is wired to its SIGINT/SIGTERM handler.
- **Paths and trust.** `junitPath` (`.xml`) and `artifactsDir` resolve inside `reportDir` (`resolveRunPaths`:
  lexical check, `realpath` of the nearest parent, `lstat` on the target; only a regular file is deleted).
  `relayUrl`, `tapflowBin`, `reportDir`, `device` come from the trusted invoker, not unvetted repo config.
  Files read are opened with `openRegularFile` (`lstat`, then `O_NONBLOCK|O_NOFOLLOW`, `fstat`): a FIFO or link
  never blocks or is followed.
- **Process supervision** lives in `supervise.ts`: exit kills the group, pipes get `killGraceMs` to close,
  a late `error` or a timeout/abort after the exit still settles; only pids above 1 other than our own are
  ever negated.
- **Text hygiene.** `cleanText` first, `redact` second, everywhere (a secret interleaved with control
  characters must not hide). Tails mask lazily at read time (a million one-byte chunks stay cheap).
- **Stale reports.** `runFlows` deletes `junitPath` before spawning; `readJunitFile` bounds the read at 512 KB.
- **Parsing untrusted XML.** `parseJunitReport` is a hand-written single-pass scanner: `indexOf` for
  terminators, character loops for attributes and references, no regular expression over the document, tags
  capped at 8 KB and 64 attributes, input at 512 KB that refuses DOCTYPE and entity declarations outside comments and CDATA. Keep it that way; do not add an XML library without an ADR.
- **Tests** use a fake HTTP relay (`upload.test.ts`), an injected `spawnImpl`, and one fake `tapflow`
  executable (`test/fake-tapflow.ts`). No real Tapflow, simulator or network.

## Repo-map row (for the root AGENTS.md, added by the CLI change)

| `packages/tapflow` (`@flowctl/tapflow`, no bin) | `uploadBuild`, `runFlows`, `childEnv`, `parseJunit`, `summarize` for Tapflow mobile runs | `src/index.ts` | nothing (npm deps: none) |
