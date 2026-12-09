---
type: ADR
id: "0047"
title: "flowctl replay can write SARIF or JUnit reports from the run results, beside an unchanged verdict"
status: accepted
date: 2026-12-09
---

## Context

CI systems show test results in their own views: JUnit XML for test summaries, SARIF for code scanning and
review annotations. `flowctl replay --json` gives the full `ReplaySummary`, so every team wrote its own converter.
A converter that reads evidence files could leak what the evidence rules keep out of a bug report.

## Decision

- `flowctl replay --report sarif|junit --report-file <path>` writes one report file after the replay. It is built
  by pure formatters in core (`report/`, exported as `formatReport`, `writeReport`, `reportPath`) from the
  `ReplaySummary` only. The CLI parses, calls and writes.
- A failed assertion or a failed step is a SARIF result (rule `flowctl/assertion-failed` or `flowctl/step-failed`)
  or a JUnit `failure`. A run with status `error` is a SARIF result with rule `flowctl/run-error` and
  `properties.status: error`, or a JUnit `error`; both carry the error kind and the hint. A passed run is a JUnit
  `testcase` only. The message names the flow, the env, the assertion (without its `sourceRef`) and the `got`
  text, cut at 2000 characters.
- Only fields of `RunResult` that are already redacted are read (`failed`, `error`, names, times). No evidence
  file, trace, console line or network entry goes into a report.
- The report never changes the verdict: status, the summary and the exit code are the same with or without it
  (ADR 0004).
- `--report` and `--report-file` go together. The path is checked before any run: inside the flows directory or
  the current directory (no `..`, no symlinked directory, not a symlink), not under `.auth`, `.git` or the runs
  directory, ending in `.sarif` or `.sarif.json` (SARIF) or `.xml` (JUnit). An existing file is replaced only when
  it is an earlier flowctl report of the same format. A refused path is a `ConfigError`, exit 2.
- XML text replaces characters XML 1.0 cannot hold with `\u{XXXX}`.

## Options considered

- **Build the reports in the CLI.** Rejected: MCP or another caller would need the same logic (CLI rules).
- **Read `run.json` and evidence for richer reports.** Rejected: it widens what can leak into a CI artefact.
- **SARIF `kind: error` for error runs.** Not possible: SARIF 2.1.0 `kind` has no `error` value, and a log with
  one is invalid. Error runs use level `error`, kind `fail` and a distinct rule.
- **Allow any file name.** Rejected: `--report-file package.json` would overwrite a project file.

## Consequences

- Easier: CI shows flowctl failures in its native views without a converter; the report is as safe to attach as
  `--json`.
- Harder: SARIF results have a logical location (the flow name) and no file position, because the summary does
  not carry the flow file's path; code scanning views that need a file show them without an annotation.
- Revisit when: a caller needs the flow file path or the step in the report (add it to `RunResult` first), or
  another format is asked for.
