import { withoutSourceRef } from '../flow/index.js';
import type { RunResult } from '../result.js';

/** The longest `got` text a report carries; the full value is in `--json` and the run's evidence. */
const MAX_GOT = 2000;

/** Why a run did not pass, in the three kinds a report tells apart. */
export type FindingRule = 'assertion-failed' | 'step-failed' | 'run-error';

/** What a report says about one run that did not pass. */
export interface Finding {
  rule: FindingRule;
  /** The step failure kind, `assertion`, or the error kind of the run. */
  type: string;
  /** The reason alone: `step 2 not_found: ...`, `assertion {...} got: ...`, `error <kind>: <hint>`. */
  detail: string;
  /** One line that names the flow, the env and the reason. */
  message: string;
}

const cut = (text: string): string =>
  text.length > MAX_GOT ? `${text.slice(0, MAX_GOT)}…` : text;

/**
 * What a report says about `r`, or `undefined` for a passed run.
 *
 * @remarks Built only from fields a run result already carries redacted (`failed`, `error`); the assertion is
 *   shown without its `sourceRef`, as a failing assertion is for the summary. It never reads evidence files.
 * @see docs/adr/0047-replay-report-formats.md
 */
export function findingOf(r: RunResult): Finding | undefined {
  if (r.status === 'passed') return undefined;
  const head = `flow ${r.flow} [${r.env}]`;
  if (r.status === 'error') {
    const kind = r.error?.kind ?? 'internal';
    const detail = `error ${kind}: ${cut(r.error?.hint ?? '')}`;
    return {
      rule: 'run-error',
      type: kind,
      detail,
      message: `${head} ${detail}`,
    };
  }
  const f = r.failed;
  if (f === undefined)
    return {
      rule: 'assertion-failed',
      type: 'failed',
      detail: 'failed',
      message: `${head} failed`,
    };
  if ('step' in f) {
    const detail = `step ${f.step} ${f.kind}: ${cut(f.message)}`;
    return {
      rule: 'step-failed',
      type: f.kind,
      detail,
      message: `${head} ${detail}`,
    };
  }
  const detail = `assertion ${JSON.stringify(withoutSourceRef(f.assertion))} got: ${cut(f.got)}`;
  return {
    rule: 'assertion-failed',
    type: 'assertion',
    detail,
    message: `${head} ${detail}`,
  };
}
