# Run result: `run.json` and `flowctl replay --json`

Two documents carry the result of a replay. Both name their shape version in `schemaVersion` (ADR 0048).

| Document | Where | JSON Schema |
|---|---|---|
| One run's result (`RunResult`) | `<flowsDir>/.runs/<run id>/run.json`, and each entry of `results` below | [run-result.schema.json](run-result.schema.json) |
| The whole replay (`ReplaySummary`) | stdout of `flowctl replay --json` | [replay-summary.schema.json](replay-summary.schema.json) |

The schemas are JSON Schema draft 2020-12. They are generated from the zod schema in
`packages/core/src/result-schema.ts` by `bun run gen:schema` and are the same ones core returns from
`runResultJsonSchema()` and `replaySummaryJsonSchema()`. `bun run check` fails when a committed file is out of date.

## Fields

`RunResult`:

| Field | Meaning |
|---|---|
| `schemaVersion` | The shape version, `1` today. Absent in a `run.json` written before ADR 0048. |
| `runId`, `flow`, `env` | The run's id (`r_` and lowercase letters or digits), the flow name and the env name. |
| `status` | `passed`, `failed` or `error`. The verdict comes only from deterministic assertions. |
| `failed` | Present when `status` is `failed`: a step failure (`step`, `kind`, `message`) or an assertion failure (`assertion`, `got`). |
| `error` | Present when `status` is `error`: a `kind` (such as `app_unreachable` or `flow_invalid`) and a `hint`. |
| `steps` | Normalised steps executed. |
| `healed`, `heals` | Indices of healed steps, and for each the locator before and after (`--heal` only). |
| `teardownFailed`, `cleanup` | Whether teardown failed, and the end-of-run cleanup of records a run created on a `shared` env. |
| `weakLocators` | Steps whose locator is not a test id or role with a name. |
| `evidence` | Paths and capped text of the run directory: `dir`, `traces`, `screenshot`, `network`, `console`, `trace` mode, `videos`. Secret values show as `***`. |
| `ms` | Wall-clock milliseconds. |
| `provenance`, `provenanceNotes` | How the flow's expected values are vouched for, and why it is not stronger. A label only. |
| `system1` | System 1 decisions, time, tokens and cost; absent when System 1 was not asked. Unknown tokens or cost are `"unknown"`, never `0`. |

`ReplaySummary`: `schemaVersion`, `results` (a list of `RunResult`), `flows` (per flow: `flow`, `runs`, `statuses`,
`flaky`), and the counts `passed`, `failed`, `flaky` and `errors`. An invalid flow file appears in `results` as an
`error` with `error.kind` `flow_invalid`, an empty `runId` and an empty `evidence.dir`.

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

## Compatibility

- `schemaVersion` is raised when a field is removed, renamed, retyped or given a new meaning, or an enum value is
  removed. A new optional field keeps it.
- The schemas allow fields they do not name, so a document with a field added by a later release still validates.
  Code that reads a result should ignore fields it does not know.
- `flowctl reconcile` reads a `run.json` with `schemaVersion` 1 or without one, and refuses another version.

## Changing the shape

Edit `result-schema.ts` and the type in `result.ts`, run `bun run gen:schema`, and update the golden
`packages/core/test/__golden__/result-schema.json`. If the change is not additive, raise `RESULT_SCHEMA_VERSION` and
the golden's `schemaVersion` together and update this page.
