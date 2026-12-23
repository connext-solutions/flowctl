import type { RunResult, TapflowSummary } from '@flowctl/tapflow';
import { terminalSafe } from './summary.js';

/** Lines of each output tail a failed run shows. */
const TAIL_LINES = 30;

/** `text` on one line, every unsafe or hidden character written out, cut to a short length. */
const safe = (text: string): string => terminalSafe(text, 300, true);

/** The last lines of a tail, each escaped, indented and marked, so no line can pass for a message of its own. */
function tail(label: string, text: string): string[] {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return [];
  return [
    `${label} (last ${Math.min(lines.length, TAIL_LINES)} lines):`,
    ...lines.slice(-TAIL_LINES).map((l) => `    | ${safe(l)}`),
  ];
}

/** True when `tapflow` itself could not be started: no exit code, no signal, no timeout, no abort, and the package's spawn hint. */
const spawnFailed = (run: RunResult): boolean =>
  run.exitCode === null &&
  run.signal === null &&
  !run.timedOut &&
  !run.aborted &&
  /^Could not (run|start) /.test(run.hint ?? '');

/** The reason the package's spawn hint gives (`Could not run tapflow: <reason>. Install Tapflow ...`), without its advice. */
const spawnReason = (hint: string): string =>
  hint
    .replace(/^Could not (run|start) [^:]*: /, '')
    .replace(/\. Install Tapflow.*$/, '');

/** The exit code of a verdict: 0 passed, 1 failed, 2 for an error or a cancelled run. */
export const exitCodeOf = (verdict: TapflowSummary['verdict']): number =>
  verdict === 'passed' ? 0 : verdict === 'failed' ? 1 : 2;

/**
 * The human summary of a mobile run.
 *
 * @remarks Every string comes from the Tapflow package already masked and neutralised (`summarize`, the run tails),
 *   and goes through `terminalSafe` here as well. The tails are printed only when the run did not pass.
 * @param kept the report directory when it is kept for `--artifacts`; printed so the files can be found.
 * @param reportProblem why the report file could not be read, when it could not.
 */
export function formatMobileRun(
  summary: TapflowSummary,
  run: RunResult,
  extra: { buildId?: string; kept?: string; reportProblem?: string },
): string {
  const { counts, junit } = summary;
  const out = [
    `mobile run: ${summary.verdict} (${counts.passed} passed, ${counts.failed + counts.error} failed, ${counts.skipped} skipped, ${Math.round(run.durationMs / 100) / 10}s)`,
  ];
  if (extra.buildId !== undefined) out.push(`build: ${safe(extra.buildId)}`);
  if (junit.available)
    for (const flow of junit.flows)
      out.push(
        `  ${flow.status === 'passed' ? 'ok  ' : flow.status === 'skipped' ? 'skip' : 'FAIL'} ${safe(flow.name)}${flow.message === undefined ? '' : `: ${safe(flow.message)}`}`,
      );
  else out.push(`  report: ${safe(extra.reportProblem ?? junit.reason)}`);
  if (junit.available && junit.suiteFailures > 0)
    out.push(
      `  report: ${junit.suiteFailures} failure(s) stated outside any flow`,
    );
  if (spawnFailed(run))
    out.push(
      `note: tapflow could not be started: ${safe(spawnReason(run.hint ?? ''))}`,
    );
  else if (summary.hint !== undefined) out.push(`note: ${safe(summary.hint)}`);
  if (summary.verdict !== 'passed')
    out.push(
      ...tail('stdout', run.stdoutTail),
      ...tail('stderr', run.stderrTail),
    );
  if (extra.kept !== undefined) out.push(`artifacts: ${safe(extra.kept)}`);
  return `${out.join('\n')}\n`;
}
