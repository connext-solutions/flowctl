# Run result reference

What `flowctl replay --json` prints and what a run leaves in `<flowsDir>/.runs/<runId>/run.json`. The types are
`RunResult` and `ReplaySummary` in `packages/core/src/result.ts`; this page describes them for people who read the
JSON from CI scripts or dashboards.

The format is still early (v0.x). Fields may be added; read only the ones you need and ignore unknown ones.

## Replay summary (`--json`)

| Field | Type | Meaning |
|---|---|---|
| `results` | `RunResult[]` | One entry per run (a flow repeated with `--repeat` has one per repeat) |
| `flows` | `FlowSummary[]` | Per flow: `flow`, `runs`, `statuses`, and `flaky` (true when repeats disagreed) |
| `passed`, `failed`, `flaky`, `errors` | number | Counts across the replay |

Exit code: `0` all passed, `1` failed or flaky, `2` error, `3` trust refusal.

## Run result

| Field | Type | Meaning |
|---|---|---|
| `runId`, `flow`, `env` | string | Which run, which flow, which environment |
| `status` | `passed` \| `failed` \| `error` | `failed` means a check or a step failed. `error` means the run could not give a verdict (app down, expired login, a guard stopped it) |
| `failed` | object, optional | Present when `status` is `failed`: either a step failure (`step`, `kind`, `message`) or an assertion failure (`assertion`, `got`) |
| `error` | `{ kind, hint }`, optional | Present when `status` is `error`. `kind` is stable, `hint` says what to do. Kinds are listed in [CONTEXT.md](../../CONTEXT.md#error-kinds) |
| `steps` | number | Steps executed |
| `healed`, `heals` | array | Steps whose locator `--heal` replaced, and whether the flow file was updated |
| `teardownFailed` | boolean | The teardown hook failed |
| `cleanup` | object, optional | On a shared env: records created and deleted (`confirmed`) and what is left (`leftover`) |
| `weakLocators` | string[] | Locators with neither a test id nor an accessible name; they replay while they match one element but break easily (ADR 0009) |
| `evidence` | object | `dir`, `traces`, `screenshot`, `network`, `console`, `trace` mode, `videos` |
| `ms` | number | Wall-clock time of the run |
| `provenance`, `provenanceNotes` | string, string[] | How the flow's expected values are vouched for. A label only; it never changes `status` |
| `system1` | object, optional | Present only when a model was asked (explore or `--heal`): `decisions`, `totalMs`, `medianMs`, `tokens`, `costUsd` (`"unknown"` when not reported) |

## Reading the status in CI

- Treat `failed` as a product or test problem and `error` as an infrastructure problem. An `error` is never
  evidence of a bug.
- `flaky: true` on a flow means repeated runs gave different statuses. The process exits `1`.
- A replay without `--heal` never has a `system1` field, which is how you can check a run used no model.

## Reports

`--report sarif|junit --report-file <path>` writes the same results as a CI report (ADR 0047). Only `flow`, `env`,
`runId`, `status`, `failed`, `error` and `ms` are read; evidence files are not.

| Run | SARIF 2.1.0 | JUnit XML |
|---|---|---|
| passed | no result | `testcase` |
| failed assertion | result, rule `flowctl/assertion-failed` | `testcase` with `failure type="assertion"` |
| failed step | result, rule `flowctl/step-failed` | `failure`, `type` is the step failure kind |
| error | result, rule `flowctl/run-error`, `properties.status: error` | `error`, `type` is the error kind |

The message is `flow <name> [<env>] ` plus `assertion <json> got: <text>`, `step <n> <kind>: <message>` or
`error <kind>: <hint>`. The SARIF location is the flow name (a logical location); SARIF has no `error` result
kind, so error runs are level `error`, kind `fail`. JUnit has one `testsuite` per flow and one `testcase` per run.

## Evidence files

| File | Content |
|---|---|
| `run.json` | The run result above |
| `trace-<profile>.zip` | Playwright trace; open with `npx playwright show-trace <file>` |
| `final.png` | Screenshot at the end |
| `network.json`, `console.json` | Recorded calls and console output, secrets shown as `***` |
| `decisions.jsonl` | System 1 decisions, only for runs that asked a model |
| `video-<profile>.webm` | Only with `--video` |

The default trace holds no DOM, headers, cookies or bodies (ADR 0030). Do not share a `--trace full` trace.
