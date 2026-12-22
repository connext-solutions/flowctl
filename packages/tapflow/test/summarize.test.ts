import { describe, expect, it } from 'vitest';
import { summarize, type RunResult } from '../src/index.js';

const run = (patch: Partial<RunResult>): RunResult => ({
  outcome: 'passed',
  exitCode: 0,
  signal: null,
  timedOut: false,
  aborted: false,
  durationMs: 1,
  stdoutTail: '',
  stderrTail: '',
  ...patch,
});
const ok = '<testsuite><testcase name="a"/></testsuite>';
const bad =
  '<testsuite><testcase name="a"/><testcase name="b"><failure message="x"/></testcase></testsuite>';

describe('summarize', () => {
  it('passes on exit 0 with a clean report', () => {
    const s = summarize(run({}), ok);
    expect(s).toMatchObject({
      verdict: 'passed',
      counts: { passed: 1, failed: 0 },
    });
    expect(s.junit.available).toBe(true);
  });

  it('is an error on exit 0 without a report', () => {
    const s = summarize(run({}), undefined);
    expect(s.verdict).toBe('error');
    expect(s.hint).toMatch(/no pass is claimed/);
    expect(s.junit).toMatchObject({ available: false });
  });

  it('is an error on exit 0 with an unreadable or empty report', () => {
    const s = summarize(run({}), '<!DOCTYPE x><testsuite/>');
    expect(s.verdict).toBe('error');
    expect(summarize(run({}), '<testsuites/>').verdict).toBe('error');
    expect(s.junit).toMatchObject({ available: false });
  });

  it('fails on exit 1 whatever the report says', () => {
    expect(summarize(run({ outcome: 'failed', exitCode: 1 }), ok).verdict).toBe(
      'failed',
    );
    expect(
      summarize(run({ outcome: 'failed', exitCode: 1 }), undefined).verdict,
    ).toBe('failed');
  });

  it('fails on a junit failure even when the exit code is 0', () => {
    const s = summarize(run({}), bad);
    expect(s.verdict).toBe('failed');
    expect(s.counts).toMatchObject({ passed: 1, failed: 1 });
  });

  it('keeps error and cancelled, and still shows a failure that was seen', () => {
    expect(
      summarize(run({ outcome: 'error', exitCode: 2 }), undefined).verdict,
    ).toBe('error');
    expect(summarize(run({ outcome: 'error', exitCode: 2 }), ok).verdict).toBe(
      'error',
    );
    expect(summarize(run({ outcome: 'error', exitCode: 2 }), bad).verdict).toBe(
      'failed',
    );
    expect(
      summarize(run({ outcome: 'cancelled', exitCode: 130 }), bad).verdict,
    ).toBe('cancelled');
  });

  it('carries the hint and the timeout flag', () => {
    expect(
      summarize(
        run({ outcome: 'error', exitCode: null, timedOut: true, hint: 'slow' }),
        undefined,
      ),
    ).toMatchObject({ timedOut: true, hint: 'slow' });
  });
});
