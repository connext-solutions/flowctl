import { describe, expect, it } from 'vitest';
import { summarize, type RunResult } from '../src/index.js';
import { rememberSecret } from '../src/secret-of.js';

const run = (): RunResult =>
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
    },
    `tflw_pat_${'a'.repeat(16)}`,
  );
const wrap = (inner: string): string => `<testsuite>${inner}</testsuite>`;

/**
 * Wall-clock bounds alone are flaky on a loaded machine (a 500 ms bound failed at 0.9 s), so the scaling is checked
 * as well: at twice the input the best of nine runs must take under 3.2 times the best at the base input. A linear
 * summary gives about 2, a quadratic regression about 4 or more. The base and the double input run alternately, so a
 * load spike hits both sides, and the minimum of several runs removes scheduler noise (a ratio of 3.26 was seen when
 * the base and the double input were timed in separate blocks on a machine under load 60). The report cap (512 KB)
 * bounds how far the input can grow, so the base is half of it.
 */
describe('summarize scales linearly with the report', () => {
  const ratio = (small: () => void, large: () => void): number => {
    let smallBest = Infinity;
    let largeBest = Infinity;
    for (let i = 0; i < 9; i += 1) {
      const t0 = performance.now();
      small();
      smallBest = Math.min(smallBest, performance.now() - t0);
      const t1 = performance.now();
      large();
      largeBest = Math.min(largeBest, performance.now() - t1);
    }
    return largeBest / smallBest;
  };
  const cases = (n: number): string => wrap('<testcase name="a"/>'.repeat(n));

  it('with 256 expected entries', () => {
    const expectedFlows = Array.from({ length: 256 }, () => 'a');
    const small = cases(12_000);
    const large = cases(24_000);
    summarize(run(), cases(2_000), { expectedFlows });
    expect(
      ratio(
        () => summarize(run(), small, { expectedFlows }),
        () => summarize(run(), large, { expectedFlows }),
      ),
    ).toBeLessThan(3.2);
  });

  it('with five secrets', () => {
    const secrets = Array.from(
      { length: 4 },
      (_v, i) => `tflw_pat_Extra${i}Secret${i}xyz`,
    );
    const body = (bytes: number): string => {
      let out = '';
      for (let i = 0; out.length < bytes; i += 1)
        out += `<testcase name="flow_${i}"/>`;
      return wrap(out);
    };
    const small = body(240_000);
    const large = body(480_000);
    summarize(run(), body(50_000), { secrets });
    expect(
      ratio(
        () => summarize(run(), small, { secrets }),
        () => summarize(run(), large, { secrets }),
      ),
    ).toBeLessThan(3.2);
  });
});
