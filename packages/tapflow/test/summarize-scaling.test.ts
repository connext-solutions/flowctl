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
 * as well, at four times the input: the best of nine runs at the large input must take under 8 times the best at the
 * small one. A linear summary gives about 4 and a quadratic regression about 16, so the bound sits far from both. A
 * 2x step with a 3.2 bound failed twice under load (ratios 3.26 and 3.33), because 2 and 4 are too close for noise.
 * The two inputs run alternately, so a load spike hits both sides, and the minimum of several runs removes scheduler
 * noise. The report cap (512 KB) bounds how far the input can grow, so the large input is close to it.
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
    const small = cases(6_000);
    const large = cases(24_000);
    summarize(run(), cases(2_000), { expectedFlows });
    expect(
      ratio(
        () => summarize(run(), small, { expectedFlows }),
        () => summarize(run(), large, { expectedFlows }),
      ),
    ).toBeLessThan(8);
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
    const small = body(120_000);
    const large = body(480_000);
    summarize(run(), body(50_000), { secrets });
    expect(
      ratio(
        () => summarize(run(), small, { secrets }),
        () => summarize(run(), large, { secrets }),
      ),
    ).toBeLessThan(8);
  });
});
