import { describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secret-of.js';

import {
  summarize,
  TapflowRunError,
  type RunResult,
  type SummarizeOptions,
} from '../src/index.js';

const run = (patch: Partial<RunResult> = {}): RunResult =>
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
const wrap = (inner: string): string => `<testsuite>${inner}</testsuite>`;
const pass = (name: string): string => `<testcase name="${name}"/>`;
const skip = (name: string): string =>
  `<testcase name="${name}"><skipped/></testcase>`;
const verdict = (xml: string, options: SummarizeOptions): string =>
  summarize(run(), xml, options).verdict;

describe('expectedFlows: passed testcases only, one per entry', () => {
  it('a skipped testcase does not satisfy an expected flow', () => {
    const xml = wrap(pass('a') + skip('b'));
    expect(verdict(xml, { expectedFlows: ['a', 'b'] })).toBe('error');
    expect(verdict(xml, { expectedFlows: ['a'] })).toBe('passed');
  });

  it('one passed testcase satisfies one entry only', () => {
    const xml = wrap(pass('login'));
    expect(verdict(xml, { expectedFlows: ['login', 'login'] })).toBe('error');
    expect(
      verdict(wrap(pass('login') + pass('login')), {
        expectedFlows: ['login', 'login'],
      }),
    ).toBe('passed');
  });

  it('two flows with the same base name need two testcases', () => {
    const xml = wrap(pass('home'));
    expect(
      verdict(xml, {
        expectedFlows: [
          ['home', 'a/home'],
          ['home', 'b/home'],
        ],
      }),
    ).toBe('error');
    expect(
      verdict(wrap(pass('home') + pass('b/home')), {
        expectedFlows: [
          ['home', 'a/home'],
          ['home', 'b/home'],
        ],
      }),
    ).toBe('passed');
  });

  it("an alias list that is another flow's name cannot take its testcase", () => {
    const xml = wrap(pass('login'));
    expect(
      verdict(xml, { expectedFlows: [['login', 'Login flow'], 'login'] }),
    ).toBe('error');
    expect(
      verdict(wrap(pass('login') + pass('Login flow')), {
        expectedFlows: [['login', 'Login flow'], 'login'],
      }),
    ).toBe('passed');
  });

  it('trims expected names but never testcase names', () => {
    expect(verdict(wrap(pass('login')), { expectedFlows: ['  login '] })).toBe(
      'passed',
    );
    expect(
      verdict(wrap(pass('login')), { expectedFlows: [['', ' login ']] }),
    ).toBe('passed');
    expect(verdict(wrap(pass('login')), { expectedFlows: [[]] })).toBe('error');
  });

  it('does not cut long names before matching', () => {
    const long = 'n'.repeat(900);
    expect(verdict(wrap(pass(long)), { expectedFlows: [long] })).toBe('passed');
    expect(
      verdict(wrap(pass(long)), { expectedFlows: ['n'.repeat(500)] }),
    ).toBe('error');
  });

  it('cleans and shortens the missing labels in the hint', () => {
    const hint = summarize(run(), wrap(pass('a')), {
      expectedFlows: [`x\n::error::y${'z'.repeat(300)}`],
    }).hint;
    expect(hint).not.toMatch(/\n/);
    expect(hint?.length).toBeLessThan(400);
  });
});

describe('summarize masks secrets in every string', () => {
  const token = 'tflw_pat_Zq3xK9mWv7LpR2dY';
  const xml = wrap(
    `<testcase name="a ${token}"><failure message="leak ${token}"/></testcase>`,
  );

  it('uses the secrets option', () => {
    const s = summarize(run({ outcome: 'failed', exitCode: 1 }), xml, {
      secrets: [token],
    });
    expect(JSON.stringify(s)).not.toContain('Zq3xK9');
  });

  it('masks the hint and the report problem', () => {
    const s = summarize(run({ hint: `see ${token}` }), `<bad ${token}`, {
      secrets: [token],
    });
    expect(JSON.stringify(s)).not.toContain('Zq3xK9');
  });

  it('masks the run token without being told when the result comes from runFlows', async () => {
    const { runFlows } = await import('../src/index.js');
    const { base } = await import('./fake-child.js');
    const result = await runFlows({
      ...base,
      token,
      spawnImpl: () => {
        throw new Error(`spawn failed for ${token}`);
      },
    });
    expect(result.outcome).toBe('error');
    const s = summarize(result, xml);
    expect(s.hint).toMatch(/withheld/);
    expect(JSON.stringify(s)).not.toContain('Zq3xK9');
  });

  it('fails closed for a copy that lost the secret, and for an empty or missing list', async () => {
    const { runFlows } = await import('../src/index.js');
    const { base } = await import('./fake-child.js');
    const result = await runFlows({
      ...base,
      token,
      spawnImpl: () => {
        throw new Error('nope');
      },
    });
    for (const copy of [
      { ...result },
      structuredClone(result),
      JSON.parse(JSON.stringify(result)) as RunResult,
    ])
      expect(() => summarize(copy, xml)).toThrow(TapflowRunError);
    expect(() => summarize({ ...result }, xml, { secrets: [] })).toThrow(
      TapflowRunError,
    );
    expect(() => summarize({ ...result }, xml, { secrets: [''] })).toThrow(
      TapflowRunError,
    );
    expect(() =>
      summarize({ ...result }, xml, {
        secrets: Array.from(
          { length: 9 },
          (_v, i) => `tflw_pat_secret${i}00000`,
        ),
      }),
    ).toThrow(TapflowRunError);
    expect(summarize({ ...result }, xml, { secrets: [token] }).verdict).toBe(
      'failed',
    );
  });
});

describe('a failure seen beats a signal exit, an abort still wins', () => {
  const failing = wrap('<testcase name="a"><failure/></testcase>');
  it.each([130, 143])(
    'exit %i with a failure and no abort is failed',
    (code) => {
      const s = summarize(
        run({ outcome: 'cancelled', exitCode: code }),
        failing,
      );
      expect(s.verdict).toBe('failed');
    },
  );
  it("the same with the caller's abort is cancelled", () => {
    expect(
      summarize(
        run({ outcome: 'cancelled', exitCode: 143, aborted: true }),
        failing,
      ).verdict,
    ).toBe('cancelled');
  });
  it('a signal exit with a clean or missing report stays cancelled', () => {
    expect(
      summarize(run({ outcome: 'cancelled', exitCode: 143 }), wrap(pass('a')))
        .verdict,
    ).toBe('cancelled');
    expect(
      summarize(run({ outcome: 'cancelled', exitCode: 130 }), undefined)
        .verdict,
    ).toBe('cancelled');
  });
});
