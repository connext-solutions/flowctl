import { parseJunitReport } from './junit.js';
import { JunitParseError, type FlowResult } from './junit-types.js';
import type { RunOutcome } from './run-args.js';
import type { RunResult } from './run.js';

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

/** Reads the report text through {@link parseJunitReport}; a missing or refused report is `unavailable`. */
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

/**
 * Combines the process outcome with the JUnit report into one deterministic verdict.
 *
 * @remarks The rule, in order:
 * 1. `cancelled` stays `cancelled`.
 * 2. `failed` when the process exited 1, or the readable report shows a failed or errored flow, or states a
 * failure outside any flow (a suite-level `failure`/`error`, or `failures`/`errors` above zero). A failure
 * that was seen is never hidden, even when the process also timed out or exited 2.
 * 3. Exit 0 is `passed` only with a readable report that holds at least one flow with status `passed`. A
 * missing, unreadable, inconsistent or empty report, or one with only skipped flows, is `error`: nothing
 * proves a flow ran.
 * 4. Any other outcome stands (`error`).
 * A pass is never invented. The caller must pass the report this run wrote: `runFlows` deletes the file at
 * `junitPath` before it spawns, so a stale report cannot be mistaken for this run's.
 * @param junitXml The report text, or `undefined` when no file exists (see `readJunitFile`).
 */
export function summarize(
  run: RunResult,
  junitXml: string | undefined,
): TapflowSummary {
  const junit = readJunit(junitXml);
  const flows = junit.available ? junit.flows : [];
  const counts = { passed: 0, failed: 0, error: 0, skipped: 0 };
  for (const flow of flows) counts[flow.status] += 1;
  const reportFailed =
    counts.failed > 0 ||
    counts.error > 0 ||
    (junit.available && junit.suiteFailures > 0);
  let verdict: Verdict;
  let hint = run.hint;
  if (run.outcome === 'cancelled') verdict = 'cancelled';
  else if (run.outcome === 'failed' || reportFailed) verdict = 'failed';
  else if (run.outcome === 'passed') {
    if (!junit.available) {
      verdict = 'error';
      hint = `tapflow exited 0 but no flow result is available (${junit.reason}); no pass is claimed.`;
    } else if (counts.passed === 0) {
      verdict = 'error';
      hint =
        'tapflow exited 0 but no flow ran (every flow was skipped); no pass is claimed.';
    } else verdict = 'passed';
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
