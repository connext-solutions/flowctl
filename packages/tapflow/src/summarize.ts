import { parseJunitReport } from './junit.js';
import { JunitParseError, type FlowResult } from './junit-types.js';
import type { RunOutcome } from './run-args.js';
import type { RunResult } from './run.js';
import { TapflowRunError } from './errors.js';
import { neutralizeTail } from './tail.js';
import { missingFlows, type ExpectedFlow, type MatchBy } from './expected.js';
import { MAX_SECRETS, redactAll } from './redact.js';
import { isUsableSecret } from './relay.js';
import { secretOf } from './secret-of.js';

/** The final word on a Tapflow run. */
export type Verdict = 'passed' | 'failed' | 'error' | 'cancelled';

/** Whether the JUnit report could be used. */
export type JunitState =
  | {
      readonly available: true;
      readonly flows: readonly FlowResult[];
      readonly suiteFailures: number;
    }
  | { readonly available: false; readonly reason: string };

/** A Tapflow run joined with its JUnit report. */
export type TapflowSummary = {
  readonly verdict: Verdict;
  readonly outcome: RunOutcome;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly junit: JunitState;
  readonly counts: {
    readonly passed: number;
    readonly failed: number;
    readonly error: number;
    readonly skipped: number;
  };
  readonly hint?: string;
};

/**
 * Reads the report text through {@link parseJunitReport}; a missing or refused report is `unavailable`.
 *
 * @remarks Nothing is masked or neutralised here; print only what `summarize` returns.
 */
export function readJunit(xml: string | undefined): JunitState {
  if (xml === undefined)
    return { available: false, reason: 'No JUnit report was written.' };
  try {
    const report = parseJunitReport(xml);
    return { available: true, ...report };
  } catch (error) {
    if (error instanceof JunitParseError)
      return { available: false, reason: error.message };
    throw error;
  }
}

/** Options of {@link summarize}. */
export type SummarizeOptions = {
  /**
   * The flows the run was asked to execute. Each entry is a name, or a list of acceptable names for one flow
   * (file base name, the flow's own `name`, the flow file path). Every entry must match the `name` or the
   * `classname` of a testcase exactly.
   */
  readonly expectedFlows?: readonly ExpectedFlow[];
  /**
   * What an expected name is compared with. The default, `name-or-classname`, accepts either. `classname` accepts
   * the `classname` only (a testcase called like another flow's path cannot stand in for it) and fails closed:
   * a run whose report has any testcase without a `classname` is an `error`, never a pass.
   */
  readonly matchBy?: MatchBy;
  /**
   * Secrets to mask in every string of the summary (flow names and messages, the report problem, the hint).
   * The token of the run is masked without being listed when `run` is the object `runFlows` returned.
   */
  readonly secrets?: readonly string[];
};

/** The base name of a flow file without its extension (`flows/login.yaml` gives `login`). */
export function flowNameOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * Combines the process outcome with the JUnit report into one deterministic verdict.
 *
 * @remarks The rule, in order:
 * 1. `cancelled` when the caller's own abort signal stopped the run (`run.aborted`): then a failure in the
 * report does not change it, and even exit 0 after the stop signal is `cancelled`. Also `cancelled` when the
 * process exited 130 or 143 on its own and the report shows no failure; with a failure in the report that is
 * `failed`.
 * 2. `failed` (unless rule 1 applies: a failure seen is never hidden EXCEPT when the caller aborted) when the process exited 1, or the readable report shows a failed or errored flow, or states a
 * failure outside any flow (a suite-level `failure`/`error`, or `failures`/`errors` above zero). A failure
 * that was seen is never hidden, even when the process also timed out or exited 2.
 * 3. Exit 0 is `passed` only with a readable report that holds at least one flow with status `passed`. A
 * missing, unreadable, inconsistent or empty report, or one with only skipped flows, is `error`: nothing
 * proves a flow ran.
 * 4. Any other outcome stands (`error`).
 * A pass is never invented. The caller must pass the report this run wrote: `runFlows` deletes the file at
 * `junitPath` before it spawns, so a stale report cannot be mistaken for this run's.
 * 5. With `expectedFlows`, an otherwise passing run is `error` unless every expected entry is matched by its
 * own testcase with status `passed` (a skipped or failed testcase never counts; one testcase satisfies one
 * entry; an alias list needs one of its names; a name matches a testcase's `name` or its `classname`, or with `matchBy: 'classname'` its `classname` only, and then a report with any testcase lacking a `classname` is an `error`). The hint lists the missing ones. Without `expectedFlows`,
 * exit 0 and any one passed testcase is a pass: a flow that never ran cannot be noticed, so the CLI should
 * pass the flows it asked for. Retries are fine (the report may hold more testcases than flows).
 *
 * Every string of the result is cleaned (flow names keep U+200C and U+200D, which are checked when the report
 * is read), has the secrets masked and is passed through `neutralizeTail`, so it is safe to print to a CI log.
 * @throws {TapflowRunError} `invalid_input` when no secret is known: `run` must be the object `runFlows`
 * returned, or `options.secrets` must list the token. A copy (spread, `structuredClone`, JSON) has lost the
 * secret; failing closed is deliberate, so an unmasked summary is never produced.
 * @param junitXml The report text, or `undefined` when no file exists (see `readJunitFile`).
 */
export function summarize(
  run: RunResult,
  junitXml: string | undefined,
  options: SummarizeOptions = {},
): TapflowSummary {
  const found = secretOf(run);
  const listed = options.secrets ?? [];
  if (
    listed.length > MAX_SECRETS ||
    listed.some((secret) => !isUsableSecret(secret))
  )
    throw new TapflowRunError(
      'invalid_input',
      `options.secrets takes at most ${MAX_SECRETS} secrets of 8 to 512 characters without white space, marks, control or format characters.`,
    );
  const secrets = [...listed, ...(found === undefined ? [] : [found])];
  if (secrets.length === 0)
    throw new TapflowRunError(
      'invalid_input',
      'summarize needs the token to mask: pass the result object of runFlows, or list the token in options.secrets.',
    );
  const scrubWith =
    (keepJoiners: boolean) =>
    (text: string): string =>
      neutralizeTail(redactAll(text, secrets, { keepJoiners }));
  const scrub = scrubWith(false);
  const scrubName = scrubWith(true);
  const summary = decide(
    run,
    readJunit(junitXml),
    options.expectedFlows ?? [],
    options.matchBy ?? 'name-or-classname',
  );
  const junit: JunitState = summary.junit.available
    ? {
        ...summary.junit,
        flows: summary.junit.flows.map((flow) => ({
          ...flow,
          name: scrubName(flow.name),
          ...(flow.classname === undefined
            ? {}
            : { classname: scrubName(flow.classname) }),
          ...(flow.message === undefined
            ? {}
            : { message: scrub(flow.message) }),
        })),
      }
    : { available: false, reason: scrub(summary.junit.reason) };
  return {
    ...summary,
    junit,
    ...(summary.hint === undefined ? {} : { hint: scrub(summary.hint) }),
  };
}

function decide(
  run: RunResult,
  junit: JunitState,
  expected: readonly ExpectedFlow[],
  by: MatchBy,
): TapflowSummary {
  const flows = junit.available ? junit.flows : [];
  const counts = { passed: 0, failed: 0, error: 0, skipped: 0 };
  for (const flow of flows) counts[flow.status] += 1;
  const reportFailed =
    counts.failed > 0 ||
    counts.error > 0 ||
    (junit.available && junit.suiteFailures > 0);
  let verdict: Verdict;
  let hint = run.hint;
  if (run.outcome === 'cancelled' && (run.aborted || !reportFailed))
    verdict = 'cancelled';
  else if (run.outcome === 'failed' || reportFailed) verdict = 'failed';
  else if (run.outcome === 'passed') {
    if (!junit.available) {
      verdict = 'error';
      hint = `tapflow exited 0 but no flow result is available (${junit.reason}); no pass is claimed.`;
    } else if (counts.passed === 0) {
      verdict = 'error';
      hint =
        'tapflow exited 0 but no flow ran (every flow was skipped); no pass is claimed.';
    } else if (
      by === 'classname' &&
      flows.some((f) => f.classname === undefined)
    ) {
      verdict = 'error';
      hint =
        'tapflow exited 0 but the report does not name every flow by its path (a testcase has no classname); no pass is claimed.';
    } else {
      const missing = missingFlows(
        expected,
        flows.filter((f) => f.status === 'passed'),
        by,
      );
      if (missing.length > 0) {
        verdict = 'error';
        hint = `tapflow exited 0 but these flows have no passed testcase in the report: ${missing.join(', ')}; no pass is claimed.`;
      } else verdict = 'passed';
    }
  } else verdict = run.outcome;
  return {
    verdict,
    outcome: run.outcome,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    junit,
    counts,
    ...(hint === undefined ? {} : { hint }),
  };
}
