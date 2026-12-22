import { parseJunitReport } from './junit.js';
import { JunitParseError, type FlowResult } from './junit-types.js';
import type { RunOutcome } from './run-args.js';
import type { RunResult } from './run.js';
import { cleanText } from './clean-text.js';
import { missingFlows, type ExpectedFlow } from './expected.js';
import { redact } from './redact.js';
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

/** Options of {@link summarize}. */
export type SummarizeOptions = {
  /**
   * The flows the run was asked to execute. Each entry is a name, or a list of acceptable names for one flow
   * (file base name, the flow's own `name`). Every entry must match a testcase name exactly.
   */
  readonly expectedFlows?: readonly ExpectedFlow[];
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
 * 1. `cancelled` when the caller's own abort signal fired (`run.aborted`), or when the process exited 130 or
 * 143 and the report shows no failure. A 130 or 143 without an abort that comes with a failed or errored
 * flow in the report is `failed`: the failure was seen and is not hidden behind a signal.
 * 2. `failed` when the process exited 1, or the readable report shows a failed or errored flow, or states a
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
 * entry; an alias list needs one of its names). The hint lists the missing ones. Without `expectedFlows`,
 * exit 0 and any one passed testcase is a pass: a flow that never ran cannot be noticed, so the CLI should
 * pass the flows it asked for. Retries are fine (the report may hold more testcases than flows).
 *
 * Every string of the result is cleaned and has the run's token masked (see `SummarizeOptions.secrets`).
 * @param junitXml The report text, or `undefined` when no file exists (see `readJunitFile`).
 */
export function summarize(
  run: RunResult,
  junitXml: string | undefined,
  options: SummarizeOptions = {},
): TapflowSummary {
  const found = secretOf(run);
  const secrets = [
    ...(options.secrets ?? []),
    ...(found === undefined ? [] : [found]),
  ];
  const scrub = (text: string): string =>
    secrets.reduce((out, secret) => redact(out, secret), cleanText(text));
  const summary = decide(run, readJunit(junitXml), options.expectedFlows ?? []);
  const junit: JunitState = summary.junit.available
    ? {
        ...summary.junit,
        flows: summary.junit.flows.map((flow) => ({
          ...flow,
          name: scrub(flow.name),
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
    } else {
      const missing = missingFlows(
        expected,
        flows.filter((f) => f.status === 'passed').map((f) => f.name),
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
