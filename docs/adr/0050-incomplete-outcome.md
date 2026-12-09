---
type: ADR
id: "0050"
title: "No `incomplete` status: a run without a trustworthy verdict is already `error` or `escalated`; the one real gap, a pass on a truncated map, gets an opt-in flag"
status: proposed
date: 2026-12-09
---

Status of this text: proposed. The owner has not accepted it, and no code exists for it.

## Context

axe-core reports `incomplete` for a check it could not decide ("needs a human"). The question is whether flowctl
needs the same, without a model ever deciding pass or fail (invariant 1, ADR 0004).

A run's outcome today is `RunStatus = 'passed' | 'failed' | 'error'` (`core/src/result.ts`). An exploration that has
not ended is `Escalated` (`status: 'escalated'`, `explore/types.ts`) or `running` (MCP, `mcp/src/runs.ts`). The CLI
exits `0` (all passed), `1` (failed or flaky), `2` (error, or `cleanup_incomplete`), `3` (trust refusal)
(`exitCodeFor` in `core/src/replay.ts`, `docs/guide.md` "Results and evidence").

Where a run can end without a trustworthy verdict, and what is reported now:

| Situation | Where | Reported now | Exit |
|---|---|---|---|
| System 1 says `DONE`, assertions not all true | `explore/loop.ts` | `DONE` is rejected (ADR 0019 point 3); after 3 rejections `escalated` / `done_rejected`. Never a verdict. | none yet |
| `DONE` before any action | `explore/loop.ts`, `Exploration.finish` | Rejected; `finish` ends `error` / `flow_invalid` | 2 |
| Step budget used up | `loop.ts` `history.length >= maxSteps` | `escalated` / `max_steps`; the contexts stay open | none yet |
| Loop, low confidence, `BLOCKED`, `action_failed`, `destructive_action` | `loop.ts` | `escalated` with the reason | none yet |
| Escalation never answered | `mcp/src/runs.ts` `sweep` after `IDLE_MS` (10 min) | `finish()` checks the assertions once: `passed` or `failed` by the verifier, or `error` / `flow_invalid` if nothing was done | 0, 1 or 2 |
| Wall-clock budget | `run/deadline.ts` | `error` / `budget_exceeded` | 2 |
| Request out of scope, destructive write, ledger problem | `ScopeGuard.overrule`, `RequestGuard.overrule` | A would-be `passed` or `failed` becomes `error` with the guard's kind: "no verdict stands on such a run" | 2 |
| Assertion skipped by a guard | `run/verifier.ts` | Cannot happen: `verify` evaluates every assertion in order and returns on the first false one; a flow needs at least one assertion (`min(1)` in `flow/schema.ts`, `explore/validate.ts`) | n/a |
| Flaky flow (`--repeat`) | `summarize` in `replay.ts` | `flaky` count, per-flow `flaky: true`; no run-level status | 1 (same as `failed`) |
| Crawl cut by a page, time or size cap | `observe/crawl.ts` | `AppMap.truncated`, `FreeChecks.truncated`; check status `passed` stays `passed` ("covers only the pages it holds", `observe/checks/schema.ts`) | 0 |
| Teardown failed | `finish.ts` | `teardownFailed: true`, verdict unchanged | not reflected |
| Cleanup left records | `finish.ts` | `cleanup.leftover`, verdict unchanged | 2 |
| Healed locator not saved | `replay.ts` | `heals[].written: false`, status `passed` | 0 |
| Provenance weaker than full | `provenance/` | `provenance` and `provenanceNotes` (ADR 0020 section h): "a label only, it never changes `status`" | 0 |

Result: nearly every situation is already covered, because the design never lets a model's stop signal become a
verdict. Two are not:

1. **A free check on a truncated map exits `0`.** The JSON carries `truncated: true`, but a CI script that reads only
   the exit code treats a pass on 3 of 200 pages as a pass.
2. **A flaky flow and a failed flow both exit `1`.** The summary tells them apart (`flaky`); the exit code does not.
   This one is deliberate: a flaky flow is not a pass either, and a script that wants the difference reads `--json`.

`teardownFailed` and a failed heal write are labels beside a valid verdict; they are not missing verdicts.

## Decision

**Do not add an `incomplete` status or exit code. Keep `RunStatus` as it is.** For the one real gap, add an opt-in
`--require-complete` flag to `flowctl observe`: when the map is `truncated`, it exits `2` (not `1`, which means "a
check failed"). Without the flag nothing changes. In the same change, `docs/guide.md` gets the table above
(shortened) under "Results and evidence", so "no verdict" is documented in one place.

Rules that stay:

- `incomplete` information never comes from a model, and never moves a run between `passed` and `failed`.
- `escalated` is not a verdict. It is not a `RunStatus`; the agent must answer it or end the run.
- Any new "not certain" signal is a deterministic fact the engine already holds (`truncated`, `flaky`, a note), named
  and counted, never a score.

## Options considered

Judged on four points: invariant 1 (ADR 0004), exit-code compatibility, MCP and CLI result compatibility, simplicity.

1. **A new `RunStatus` value `incomplete`.**
   - Invariant 1: safe if only the engine sets it, but it creates a third non-pass outcome that a reader may treat as
     soft-pass. A flow that fails assertions "incompletely" invites a model to argue for it.
   - Exit codes: needs a new code or a fold into `1` or `2`; either changes meaning for existing CI scripts.
   - Compatibility: `RunStatus` is a closed union in core, the `run.json` zod schema (`reconcile/project/run-json.ts`
     `z.enum`), the MCP result and `FlowSummary.statuses`; every consumer must handle it. The classifier (ADR 0036)
     reads `status` and would need a new branch.
   - Simplicity: worst. And it has almost nothing to label, since the table above shows the situations already end
     `error` or `escalated`.
2. **Keep `status`, add a `confidence` / notes field (like `provenanceNotes`).**
   - Invariant 1: safe if notes are fixed strings from the engine. `confidence` is a trap: ADR 0036 uses
     `confidence` for rule hits, and System 1 uses it for model probabilities; a third meaning, or a `high`/`low`
     rating on a run, reads like a model's certainty. Reject the name `confidence`; a `notes` list is acceptable.
   - Exit codes: unchanged.
   - Compatibility: additive; `provenanceNotes` shows the pattern (`result.ts`, `finish.ts`, `summary.ts`).
   - Simplicity: moderate cost, but it only duplicates `truncated` and `flaky`, which already exist as typed facts.
     Another list of strings next to `provenanceNotes` makes a reader ask which one to read.
3. **Reuse `error` kinds** (for example `error` / `incomplete_coverage`).
   - Invariant 1: safe; `error` already means "no verdict".
   - Exit codes: `2`, which is right for CI.
   - Compatibility: `ErrorKind` is a closed union copied in `run-json.ts` and in the classifier table
     (`reconcile/classify/run-rules.ts`), so a new kind needs both. Fine for a run. But a truncated crawl did produce
     a real verdict on the pages it saw; calling it `error` hides real findings, and `observe` deliberately has no
     top-level status.
   - Simplicity: small, but it misdescribes a crawl that worked.
4. **Do nothing.**
   - Invariant 1: safe.
   - Exit codes, compatibility: unchanged.
   - Simplicity: best. Cost: a script that reads only the exit code treats a truncated crawl as complete.
5. **Chosen: do nothing for `RunStatus`, document the table, add one opt-in flag for the truncated crawl.**
   The flag is the only part of option 3 that fits (exit `2`), applied where the fact already exists and without
   hiding the checks' real result.

Rejected without a table: an LLM judging "is this run certain enough". It is what ADR 0004 refuses.

## Consequences

- **Easier:** no change to `RunStatus`, `run.json`, the MCP result, the classifier or any existing exit code. The
  reader finds in one table what each stop means.
- **Harder:** a team that wants axe-like three-way reporting for replay must build it from `--json`
  (`flaky`, `error.kind`, `heals`, `provenanceNotes`). A flaky flow still exits `1`.
- **What would change if accepted** (no code in this ADR):
  - `packages/cli/src/observe-cmd.ts` and `argv.ts`: `--require-complete`; `usage.ts` text.
  - `packages/cli/test/cli.browser.test.ts`: a truncated crawl exits `0` without the flag and `2` with it.
  - `packages/cli/README.md` exit-code table and `docs/guide.md` "Results and evidence": the new row and the table.
  - `docs/adr/README.md`: the index row.
  - No change to `core`'s public exports, `RunStatus`, `ErrorKind` or `exitCodeFor`.
- **Revisit when:**
  - a real CI user needs to separate "flaky" from "failed" by exit code (then a `--flaky-exit` flag, not a status);
  - a new feature produces a run that is neither verdict nor error and cannot be an escalation (for example a
    derived case whose assertion cannot be evaluated because its `sourceRef` text vanished). Then reopen option 1
    with that concrete case;
  - `escalated` appears in CLI replay (today only exploration produces it, through MCP).

## Advice

Open questions for the owner:

1. Is a pass on a truncated crawl a problem for any real user today? If not, accept "do nothing" and drop the flag.
2. Should `--require-complete` exit `2` (not a verdict) or `1` (a check on missing pages did not pass)? This ADR
   says `2`.
3. Should flaky get its own exit code, accepting a break for scripts that test `$? -eq 1`?
4. Should a `teardownFailed` run without a leftover record change the exit code? It does not now.
5. Is `sweep`'s end of an unanswered escalation after 10 minutes, which can return a real `passed` or `failed`
   from the assertions as they stand, acceptable? It is deterministic, but the run ended without the agent's say.
6. ADR number: this file is 0050 as requested, but `main` ends at 0045. Renumber to 0046 if the gap is not intended.
