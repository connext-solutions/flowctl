import { JunitParseError, parseJunit, type FlowResult } from './junit.js';
import type { RunOutcome } from './run-args.js';
import type { RunResult } from './run.js';

/** The final word on a Tapflow run. */
export type Verdict = 'passed' | 'failed' | 'error' | 'cancelled';

/** Whether the JUnit report could be used. */
export type JunitState =
  | { readonly available: true; readonly flows: readonly FlowResult[] }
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

/** Reads the report text through {@link parseJunit}; a missing or refused report is `unavailable`, never a pass. */
export function readJunit(xml: string | undefined): JunitState {
  if (xml === undefined)
    return { available: false, reason: 'No JUnit report was written.' };
  try {
    return { available: true, flows: parseJunit(xml) };
  } catch (error) {
    if (error instanceof JunitParseError)
      return { available: false, reason: error.message };
    throw error;
  }
}

/**
 * Combines the process outcome with the JUnit report into one deterministic verdict.
 *
 * @remarks The rule, in order: a `cancelled` outcome stays `cancelled`; exit code 1, or any flow that
 * `failed` or hit an `error` in a readable report, is `failed` (a failure seen is never hidden, even when the
 * process also timed out or exited 2); otherwise the outcome stands: exit 0 is `passed`, anything else `error`. The verdict
 * is never better than the exit code: a missing or unreadable report is recorded as unavailable and does not
 * turn a failure into a pass nor invent a failure from nothing. A report that shows a failure while the exit
 * code is 0 is `failed`, because a failing flow is a failing run.
 */
export function summarize(
  run: RunResult,
  junitXml: string | undefined,
): TapflowSummary {
  const junit = readJunit(junitXml);
  const flows = junit.available ? junit.flows : [];
  const counts = { passed: 0, failed: 0, error: 0, skipped: 0 };
  for (const flow of flows) counts[flow.status] += 1;
  const reportFailed = counts.failed > 0 || counts.error > 0;
  let verdict: Verdict;
  if (run.outcome === 'cancelled') verdict = 'cancelled';
  else if (run.outcome === 'failed' || reportFailed) verdict = 'failed';
  else verdict = run.outcome;
  return {
    verdict,
    outcome: run.outcome,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    junit,
    counts,
    ...(run.hint === undefined ? {} : { hint: run.hint }),
  };
}
