import { describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secret-of.js';

import { summarize, type RunResult } from '../src/index.js';

const run = (patch: Partial<RunResult>): RunResult =>
  rememberSecret(
    {
      outcome: 'passed',
      junitPath: '/r/junit.xml',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      durationMs: 1,
      stdoutTail: '',
      stderrTail: '',
      ...patch,
    },
    'tflw_pat_testsecret0000',
  );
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
      summarize(
        run({ outcome: 'cancelled', exitCode: 130, aborted: true }),
        bad,
      ).verdict,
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

describe('summarize verdict table', () => {
  const suite = (body: string): string =>
    `<testsuites><testsuite>${body}</testsuite></testsuites>`;
  const pass = '<testcase name="a"/>';
  const skip = '<testcase name="s"><skipped/></testcase>';
  const fail = '<testcase name="f"><failure message="x"/></testcase>';
  const err = '<testcase name="e"><error message="x"/></testcase>';

  it('exit 0 with only skipped flows is an error, not a pass', () => {
    const s = summarize(run({}), suite(skip));
    expect(s.verdict).toBe('error');
    expect(s.hint).toMatch(/no flow ran/);
  });

  it('exit 0 with passed and skipped flows passes', () => {
    expect(summarize(run({}), suite(pass + skip)).verdict).toBe('passed');
  });

  it('an error testcase fails the run', () => {
    expect(summarize(run({}), suite(pass + err)).verdict).toBe('failed');
  });

  it('cancelled stays cancelled with a clean or missing report', () => {
    const cancelled = run({
      outcome: 'cancelled',
      exitCode: 130,
      aborted: true,
    });
    expect(summarize(cancelled, suite(pass)).verdict).toBe('cancelled');
    expect(summarize(cancelled, undefined).verdict).toBe('cancelled');
  });

  it('a timeout with a failing partial report is failed, with a clean one an error', () => {
    const timeout = run({ outcome: 'error', exitCode: null, timedOut: true });
    expect(summarize(timeout, suite(fail)).verdict).toBe('failed');
    expect(summarize(timeout, suite(pass)).verdict).toBe('error');
  });

  it('exit 0 after an abort is still cancelled', () => {
    expect(
      summarize(run({ outcome: 'cancelled', aborted: true }), suite(pass))
        .verdict,
    ).toBe('cancelled');
  });

  it('reads a nested testsuites/testsuite report and keeps duplicate names', () => {
    const s = summarize(run({}), suite(pass + pass));
    expect(s.counts.passed).toBe(2);
    expect(s.verdict).toBe('passed');
  });

  it('a failure stated outside any testcase fails an exit 0 run', () => {
    const s = summarize(run({}), suite(`<failure message="suite"/>${pass}`));
    expect(s.verdict).toBe('failed');
    const attr = '<testsuite failures="1"><testcase name="a"/></testsuite>';
    expect(summarize(run({}), attr).verdict).toBe('failed');
  });

  it('an inconsistent report is unavailable and an exit 0 run is an error', () => {
    const s = summarize(
      run({}),
      '<testsuite tests="5"><testcase name="a"/></testsuite>',
    );
    expect(s.junit.available).toBe(false);
    expect(s.verdict).toBe('error');
  });
});
