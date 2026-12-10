import {
  appMapPath,
  type CheckFinding,
  type FreeChecks,
  type LoadedConfig,
  observe,
  type Observation,
  observeSummary,
  type TrustStore,
  writeAppMap,
} from '@flowctl/core';
import type { Values } from './argv.js';
import { terminalSafe } from './summary.js';

/** At most this many findings the human summary prints; the rest are in `checks.json`. */
const MAX_PRINTED = 20;

/** One finding as a line: the check, the page and what was seen there. Page text is escaped. */
function findingLine(f: CheckFinding): string {
  const seen =
    f.message !== undefined
      ? `console error ${JSON.stringify(f.message)}`
      : f.target !== undefined
        ? `link to ${f.target} (${String(f.status ?? 0)})`
        : f.call !== undefined
          ? `call ${f.call.method} ${f.call.origin ?? ''}${f.call.path} ${String(f.status ?? 0)}`
          : f.status === 0
            ? 'no answer'
            : `document ${String(f.status ?? 0)}`;
  return `  ${f.check} ${terminalSafe(f.page)}: ${terminalSafe(seen)}`;
}

/**
 * The free-check lines: the verdict with the failed checks and their finding counts, then at most 20 findings, how
 * many more `checks.json` holds, and how many it does not keep (`omitted`, past each check's cap).
 *
 * @internal exported for the CLI's tests.
 */
export function formatChecks(c: FreeChecks, file: string): string[] {
  const failed = c.checks.filter((r) => r.status === 'failed');
  const findings = failed.flatMap((r) => r.findings);
  const omitted = failed.reduce((n, r) => n + r.omitted, 0);
  return [
    failed.length === 0
      ? `Checks: passed (${c.checks.length} checks${c.truncated ? ', on a truncated map' : ''})`
      : `Checks: failed (${failed.map((r) => `${r.id}: ${String(r.findings.length + r.omitted)}`).join(', ')})`,
    ...findings.slice(0, MAX_PRINTED).map(findingLine),
    ...(findings.length > MAX_PRINTED
      ? [`  … ${String(findings.length - MAX_PRINTED)} more in checks.json`]
      : []),
    ...(omitted > 0
      ? [
          `  … ${String(omitted)} more not kept in checks.json (past a check's finding cap, counted in omitted)`,
        ]
      : []),
    `Checks file: ${file}`,
  ];
}

/** The human summary: one header line, one line per page, the free checks, then where the map is. Page text is escaped. */
function formatObservation(o: Observation, out: string | undefined): string {
  const { map, run, budget } = o;
  const lines = [
    `Observed ${map.pages.length} page(s) on ${map.origin} (env ${run.env}), run ${run.runId}${map.truncated ? ', truncated' : ''}`,
    ...map.pages.map((p) => {
      const extra = [
        `${p.controls.length} controls`,
        `${p.forms.length} forms`,
        `${p.calls.length} calls`,
        ...(p.consoleErrors.length > 0
          ? [`${p.consoleErrors.length} console errors`]
          : []),
        ...(p.refused.length > 0 ? [`refused: ${p.refused.join(', ')}`] : []),
      ].join(', ');
      return `  ${String(p.status).padStart(3)} ${terminalSafe(p.path)}  ${extra}`;
    }),
    `Budget: ${budget.pages.used}/${budget.pages.max} pages, ${budget.wallClockMs} ms, cost ${budget.costUsd}${budget.stoppedBy === undefined ? '' : `; stopped by the ${budget.stoppedBy} budget`}`,
    ...(run.error === undefined
      ? []
      : [`error: ${run.error.kind}: ${terminalSafe(run.error.hint)}`]),
    ...(o.checks === undefined
      ? []
      : formatChecks(o.checks.result, o.checks.file)),
    `Map: ${o.file}`,
    ...(out === undefined ? [] : [`Copy: ${out}`]),
  ];
  return `${lines.join('\n')}\n`;
}

/** What the exit code of an observe run depends on. */
export interface ObserveOutcome {
  error: boolean;
  failed: boolean;
  truncated: boolean;
}

/**
 * The exit code of `flowctl observe`: `2` for an error, `1` for a failed free check, `0` for a pass. With
 * `--require-complete`, a pass on a truncated map is `2`: no verdict on the pages that were not seen. A failed check
 * stays `1`, since its finding is certain on the pages that were (ADR 0050).
 *
 * @internal exported for the CLI's tests.
 */
export function observeExit(
  o: ObserveOutcome,
  requireComplete: boolean,
): number {
  if (o.error) return 2;
  if (o.failed) return 1;
  return requireComplete && o.truncated ? 2 : 0;
}

/** The line a run that `--require-complete` refuses ends with. */
const INCOMPLETE =
  'Incomplete: the map is truncated and --require-complete is set; raise target.budgets.pages or narrow --start';

/**
 * `flowctl observe`: crawls the env read-only (core `observe`), prints a short summary with the free checks (or
 * `--json`, core `observeSummary`), and copies the map to `--out` when given (core `writeAppMap`, contained in the
 * flows root, checked before the crawl).
 *
 * @returns the exit code from {@link observeExit}.
 * @throws {ConfigError} for an unknown env or an `--out` path outside the flows root.
 * @throws {FlowError} for an unknown profile or a start that is not a path.
 * @see docs/adr/0033-read-only-crawl.md (amendment: free checks)
 * @see docs/adr/0050-incomplete-outcome.md
 */
export async function observeCmd(
  cfg: LoadedConfig,
  values: Values,
  store: TrustStore | undefined,
  write: (text: string) => void,
): Promise<number> {
  if (values.out !== undefined) appMapPath(cfg, values.out);
  const o = await observe(cfg, {
    env: values.env,
    profile: values.profile,
    start: values.start,
    store,
  });
  const out =
    values.out === undefined ? undefined : writeAppMap(cfg, o.map, values.out);
  write(
    values.json
      ? `${JSON.stringify(observeSummary(o, out), null, 2)}\n`
      : formatObservation(o, out),
  );
  const code = observeExit(
    {
      error: o.run.status === 'error',
      failed: o.checks?.result.status === 'failed',
      truncated: o.map.truncated,
    },
    values['require-complete'],
  );
  if (code === 2 && o.run.status !== 'error' && !values.json)
    write(`${INCOMPLETE}\n`);
  return code;
}
