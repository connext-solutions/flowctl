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
- **Paths and trust.** `reportDir` and `flowsRoot` are required (no `cwd` fallback). `reportDir` must be empty
  or new (created, parent must exist): nothing the repository owns can be reached, so `pom.xml` or
  `.github/workflows` can never be picked. `confine.ts` walks every component below a real root with `lstat`:
  no symlink, nothing but directories on the way; report paths also refuse dot-leading components, must not
  exist and may not overlap (NFC + lower-case folded; Tapflow may clear `artifactsDir`). Flows must exist under
  `flowsRoot` with `.yaml`/`.yml`, no `.git` component, no symlink, one hard link (`.tapflow`, `.maestro` are
  fine). The build must exist under `buildRoot`. `runFlows` creates the parent directory of `junitPath` after
  the checks. A symlink given as `reportDir` is followed once and the real path is used.
  `relayUrl`, `tapflowBin`, `reportDir`, `device` come from the trusted invoker, not unvetted repo config.
  Files read are opened with `openRegularFile` (`lstat`, then `O_NONBLOCK|O_NOFOLLOW`, `fstat`): a FIFO or link
  never blocks or is followed.
- **Process supervision** lives in `supervise.ts`: exit kills the group, pipes get `drainMs` (separate from `killGraceMs`) to close,
  a late `error` or a timeout/abort after the exit still settles; only pids above 1 other than our own are
  ever negated.
- **Text hygiene.** `redact` masks the raw text first and the cleaned text second (a CSI in front of a token
  must not eat its head); white space, control characters and combining marks between token characters are
  ignored, and every 8-character window of every spelling is masked. A token with control characters is
  refused. Text from libraries goes through `safeReason`. Tails are kept raw, masked at read time and passed
  through `neutralizeTail` (lines starting `::` or `##` get a visible marker); a consumer that prints other
  run text to CI must do the same. `summarize` masks the run's token (via `runFlows`' result object) and any
  `secrets` (at most 8, 8 to 512 characters without white space, marks, control or format characters; the run token is extra) in every string; with neither it throws, never an unmasked summary. A token is 16 to 512
  characters without white space, marks or control/format characters. Summary strings also go through
  `neutralizeTail` (flow names keep U+200C/U+200D, other zero-width characters are refused when the report is
  read). `redact` is for accidental echo only; README lists the encodings it does not cover.
- **Report names are exact.** A testcase name that cleaning or trimming would change makes the report
  `malformed`; `expectedFlows` is matched against `passed` testcases only, one testcase per entry; an alias matches the testcase `name` or `classname` (exact), so a flow with a custom `name:` is found by its file path. `matchBy: 'classname'` matches the `classname` only and fails closed (`error`) when any testcase has none; use it when one flow's `name:` could equal another flow's path.
- **Stale reports.** `runFlows` deletes `junitPath` before spawning; `readJunitFile` bounds the read at 512 KB.
- **Parsing untrusted XML.** `parseJunitReport` is a hand-written single-pass scanner: `indexOf` for
  terminators, character loops for attributes and references, no regular expression over the document, tags
  capped at 8 KB outside quotes, 64 KB per value and 64 attributes, comments must be well formed, input at 512 KB that refuses DOCTYPE and entity declarations outside comments and CDATA. Keep it that way; do not add an XML library without an ADR.
- **Tests** use a fake HTTP relay (`upload.test.ts`), an injected `spawnImpl`, and one fake `tapflow`
  executable (`test/fake-tapflow.ts`). No real Tapflow, simulator or network.

## Repo-map row (for the root AGENTS.md, added by the CLI change)

| `packages/tapflow` (`@flowctl/tapflow`, no bin) | `uploadBuild`, `runFlows`, `childEnv`, `parseJunit`, `summarize`, `flowNameOf`, `cleanText`, `redact`, `neutralizeTail` for Tapflow mobile runs | `src/index.ts` | nothing (npm deps: none) |
