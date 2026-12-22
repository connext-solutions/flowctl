# @flowctl/tapflow

Run mobile app tests through [Tapflow](https://www.tapflow.dev) (self-hosted relay that streams iOS
simulators and Android emulators) from flowctl. Source-only building blocks; the CLI is the caller.

| Function | Does |
|---|---|
| `uploadBuild({ relayUrl, token, file, status?, label?, timeoutMs?, fetchImpl? })` | `POST /api/v1/builds` (multipart, bearer token); returns `{ id }`. Accepts iOS simulator `.app.zip` / `.tar.gz` / `.tgz` and Android `.apk`, at most 500 MB, a regular non-empty file that is not a symlink; an `.ipa` is refused with a hint. Never follows redirects. `timeoutMs` is an integer 1 to 2147483647 and covers reading the answer too. Throws `TapflowUploadError` with a `kind` (relay 413 is `file_too_large`). |
| `runFlows({ relayUrl, token, device, buildId, flows, junitPath, env, timeoutMs, reportDir?, artifactsDir?, record?, tapflowBin?, cwd?, signal?, killGraceMs?, spawnImpl? })` | Spawns `tapflow flow run` without a shell; returns `{ outcome: 'passed' \| 'failed' \| 'error' \| 'cancelled', exitCode, signal, timedOut, aborted, durationMs, stdoutTail, stderrTail, hint? }`. Exit 0 passed, 1 failed, 2 error, 130/143 cancelled, anything else error. `junitPath` (must end in `.xml`) and `artifactsDir` must resolve inside `reportDir` (default `cwd`, else the working directory), links included; an existing `junitPath` is deleted before spawning (only a regular file), so a report found afterwards is this run's. Needs POSIX (throws `unsupported_platform` on Windows). |
| `parseJunitReport(xml)` / `parseJunit(xml)` | Per-flow `{ name, status, message?, durationMs? }`; the report form also gives `suiteFailures` (failures stated outside a testcase). Hand-written scanner, no regular expression over the document, 512 KB cap, tags limited to 8 KB and 64 attributes; refuses DOCTYPE and entities (not inside comments or CDATA), an unclosed element, a testcase outside a testsuite, repeated or upper-case known attributes, and non-integer `tests`/`failures`/`errors`/`skipped`. A suite whose `tests` is higher than the testcases inside it is `inconsistent` (a flow went missing); a lower number is fine (retries). |
| `readJunitFile(path)` | Bounded read (512 KB) of the report; `undefined` when missing; a symlink, FIFO or other non-regular file is `unreadable` without being opened. Throws `JunitParseError` (`too_large`, `unreadable`). |
| `summarize(run, junitXml?, { expectedFlows? })` | One verdict. `failed`: exit 1, a failed or errored flow, or a failure outside any flow. `passed`: exit 0 and a readable report with at least one passed flow. Exit 0 with a missing, unreadable, empty or skipped-only report is `error` ("no flow ran"). With `expectedFlows` (names, or lists of aliases such as `flowNameOf(file)` and the flow's own name) every expected flow must appear as a testcase, else `error` and the hint lists them; without it exit 0 plus any one passed testcase is a pass, so a flow that never ran goes unnoticed. `skipped` is never a pass; retries (more testcases than flows) are fine. `cancelled` always wins. |

Lifecycle of `runFlows`: the child leads its own process group. The first of timeout and abort is the recorded
cause; it sends SIGTERM once and SIGKILL after `killGraceMs`. When the child closes, the group gets a final
SIGKILL so grandchildren do not outlive the run. If the caller itself dies (Ctrl-C) the detached child is not
stopped: wire `signal` to the caller's SIGINT/SIGTERM handler.

The relay URL is the WebSocket form (`ws://host:8080`, `wss://...`); `http`/`https` are accepted and mapped. No path, query, fragment, credentials, backslash or whitespace.
`ws` and `http` are fine on a LAN, but then the token and the build travel in cleartext on that network.

Trust: `relayUrl`, `tapflowBin`, `reportDir`, `device` and the token decide what is executed, where files are deleted and where the token goes. They must come from the trusted invoker (the CLI's `resolveTapflow`, environment), never from a repository's own configuration without review.

All text from a relay, a report or a child (errors, names, messages, hints, output tails) is cleaned of ANSI, control, bidi and zero-width characters before it is returned, and the token is masked after that (raw, URL-encoded, JSON-escaped, base64 and hex forms, and any run of 6 or more leading characters). `uploadBuild` and `runFlows` need POSIX and refuse Windows.

The token (`tflw_pat_...`) is never put in argv, a URL or a message. `runFlows` hands it to the child as
`TAPFLOW_TOKEN`; the caller passes the base `env` (include `PATH`); `childEnv(base, extra)` keeps only `PATH`, `HOME`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `DEVELOPER_DIR`, `JAVA_HOME`, `LANG`, `LC_ALL`, `TZ`, `TMPDIR` and drops the rest. 

Tapflow's flow YAML is its own format (`tapOn`, `inputText`, `assertVisible`, ...); flowctl does not parse it.
Failure screenshots land in the `artifactsDir` (Tapflow's default is `.tapflow/artifacts/`).
