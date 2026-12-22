# @flowctl/tapflow

Run mobile app tests through [Tapflow](https://www.tapflow.dev) (self-hosted relay that streams iOS
simulators and Android emulators) from flowctl. Source-only building blocks; the CLI is the caller.

| Function | Does |
|---|---|
| `uploadBuild({ relayUrl, token, file, status?, label?, timeoutMs?, fetchImpl? })` | `POST /api/v1/builds` (multipart, bearer token); returns `{ id }`. Accepts iOS simulator `.app.zip` / `.tar.gz` / `.tgz` and Android `.apk`, at most 500 MB; an `.ipa` is refused with a hint. Never follows redirects. Throws `TapflowUploadError` with a `kind`. |
| `runFlows({ relayUrl, token, device, buildId, flows, junitPath, env, timeoutMs, artifactsDir?, record?, tapflowBin?, cwd?, signal?, killGraceMs?, spawnImpl? })` | Spawns `tapflow flow run` without a shell; returns `{ outcome: 'passed' \| 'failed' \| 'error' \| 'cancelled', exitCode, timedOut, aborted, stdoutTail, stderrTail, hint? }`. Exit 0 passed, 1 failed, 2 error, 130/143 cancelled, anything else error. |
| `parseJunit(xml)` | Per-flow `{ name, status, message?, durationMs? }`. Refuses DOCTYPE and entities; bounded to 2 MB. |
| `summarize(run, junitXml?)` | One verdict. Failed if exit code 1 or any flow failed or errored. Passed only with exit 0 and a readable report with at least one flow; exit 0 with a missing, unreadable or empty report is `error`. Never a pass nothing proves. |

The relay URL is the WebSocket form (`ws://host:8080`, `wss://...`); `http`/`https` are accepted and mapped. No path, query, fragment, credentials, backslash or whitespace.
`ws` and `http` are fine on a LAN. A URL with credentials, a query or a fragment is refused.

The token (`tflw_pat_...`) is never put in argv, a URL or a message. `runFlows` hands it to the child as
`TAPFLOW_TOKEN`; the caller passes the base `env` (include `PATH`); `childEnv(base, extra)` keeps only `PATH`, `HOME`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `DEVELOPER_DIR`, `JAVA_HOME`, `LANG`, `LC_ALL`, `TZ`, `TMPDIR` and drops the rest. A symlinked build file is refused.

Tapflow's flow YAML is its own format (`tapOn`, `inputText`, `assertVisible`, ...); flowctl does not parse it.
Failure screenshots land in the `artifactsDir` (Tapflow's default is `.tapflow/artifacts/`).
