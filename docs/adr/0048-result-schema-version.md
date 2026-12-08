---
type: ADR
id: "0048"
title: "run.json and replay --json carry a schemaVersion, and their JSON Schema is generated from the zod schema core already uses"
status: accepted
date: 2026-12-09
---

## Context

`run.json` and `flowctl replay --json` are read by other programs: CI steps, dashboards, the reconcile command and
agents. Their shape was only a TypeScript interface (`RunResult`) and a second, partial zod schema inside
`reconcile/project/run-json.ts`. A reader could not tell which shape it held, and a field change was visible only in
code review.

## Decision

- `RunResult` and `ReplaySummary` have a required `schemaVersion`, today `1` (`RESULT_SCHEMA_VERSION`). `run.json`
  has it at the top level, the `--json` document has it at the top level and in each of `results`.
- The version is raised for a change an old reader cannot absorb: a field removed, renamed, retyped or given a new
  meaning, or an enum value removed. A new optional field, or a new enum value of an open kind, keeps it.
- One zod definition (`core/src/result-schema.ts`) describes the whole result. The reader of `run.json` is derived
  from it (`RunResultSchema.omit(...)`), so the two cannot drift. Zod's own `z.toJSONSchema` generates the JSON
  Schema (draft 2020-12) of `run.json` and of the `--json` document; no dependency is added.
- The generated schemas are exported from core (`runResultJsonSchema`, `replaySummaryJsonSchema`) and committed as
  `docs/reference/run-result.schema.json` and `docs/reference/replay-summary.schema.json` by
  `scripts/gen-json-schema.mjs` (`bun run gen:schema`). `bun run check` runs it with `--check` and fails when a
  committed file is out of date.
- The published schema is open: objects allow fields it does not name, so an additive field does not invalidate a
  document against an older copy of the schema. The assertions inside `failed.assertion` keep the flow format's strict
  shapes.
- Readers stay tolerant. A `run.json` without `schemaVersion` (written before this decision) is read as version 1,
  and one without `provenance` as `unclassified`, as before.
- A golden test (`core/test/__golden__/result-schema.json`) records the generated schemas with the version they were
  recorded at. A field change fails it, and the person changing it chooses: regenerate the golden (additive), or raise
  the version in code and in the golden together.

## Options considered

- **A hand-written JSON Schema file.** Rejected: it would drift from the code in a third place.
- **A JSON Schema library (`zod-to-json-schema`, `ajv` for validation).** Rejected: zod 4 generates JSON Schema and
  can build a validator from one (`z.fromJSONSchema`), so the tests need nothing new.
- **Version only `run.json`, not the `--json` document.** Rejected: the document is the other shape consumers parse,
  and its results are the same shape.
- **A closed schema (`additionalProperties: false`).** Rejected: it makes every additive field a breaking change for
  anyone who validates.

## Consequences

**Easier.** A consumer can check `schemaVersion` and validate against a published file. A shape change cannot reach a
release unnoticed.

**Harder.** Every `RunResult` literal in code and tests names the version. A schema change means regenerating two
committed files and the golden.

**Revisit when.** A second version exists (readers then need a policy for versions newer than they know: today
`reconcile` accepts only version 1 or none), or a consumer needs the schema served from a stable URL.
