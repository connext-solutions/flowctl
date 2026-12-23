import { describe, expect, it } from 'vitest';
import {
  JunitParseError,
  parseJunitReport,
  summarize,
  TapflowRunError,
  type RunResult,
  MAX_SECRETS,
  redactAll,
} from '../src/index.js';
import { rememberSecret } from '../src/secret-of.js';

const T = 'tflw_pat_Zq3xK9mWv7LpR2dY';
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
    T,
  );
const wrap = (inner: string): string => `<testsuite>${inner}</testsuite>`;
const kind = (xml: string): string => {
  try {
    parseJunitReport(xml);
    return 'ok';
  } catch (error) {
    return error instanceof JunitParseError ? error.kind : 'other';
  }
};
const longest = (text: string, secret: string): number => {
  let best = 0;
  for (let i = 0; i < secret.length; i += 1)
    for (let n = best + 1; i + n <= secret.length; n += 1)
      if (text.includes(secret.slice(i, i + n))) best = n;
      else break;
  return best;
};

describe('summary strings are safe to print', () => {
  it('neutralises command-looking names, messages and hints', () => {
    const xml = wrap(
      '<testcase name="::add-mask::x"><failure message="##[error]y"/></testcase><testcase name="+++ fold"/>',
    );
    const s = summarize(
      run({ outcome: 'failed', exitCode: 1, hint: '::stop-commands::t' }),
      xml,
    );
    expect(s.hint?.startsWith('\u2502 ')).toBe(true);
    if (!s.junit.available) throw new Error('report expected');
    expect(s.junit.flows.map((f) => f.name)).toEqual([
      '\u2502 ::add-mask::x',
      '\u2502 +++ fold',
    ]);
    expect(s.junit.flows[0]?.message).toBe('\u2502 ##[error]y');
  });

  it('masks a token split by escape references in a message', () => {
    const woven = `${T.slice(0, 7)}&#27;[${T[7]}${T.slice(8, 15)}&#27;[${T[15]}${T.slice(16)}`;
    const xml = wrap(
      `<testcase name="a"><failure message="${woven}"/></testcase>`,
    );
    const s = summarize(run({ outcome: 'failed', exitCode: 1 }), xml);
    if (!s.junit.available) throw new Error('report expected');
    expect(longest(s.junit.flows[0]?.message ?? '', T)).toBeLessThan(8);
  });

  it('masks every secret of the list and the hint of a failed run', () => {
    const other = 'tflw_pat_Other9876543210';
    const xml = wrap(
      `<testcase name="n ${other}"><failure message="m ${T}"/></testcase>`,
    );
    const s = summarize(
      run({ outcome: 'failed', exitCode: 1, hint: `h ${T}` }),
      xml,
      { secrets: [other] },
    );
    expect(JSON.stringify(s)).not.toContain('Zq3xK9');
    expect(JSON.stringify(s)).not.toContain('Other98');
  });
});

describe('test case names', () => {
  it('keeps an emoji ZWJ sequence, a Persian ZWNJ and an escaped ampersand', () => {
    const names = ['👩\u200d💻 login', 'می\u200cخواهم', 'a &amp; b'];
    const xml = wrap(names.map((n) => `<testcase name="${n}"/>`).join(''));
    const s = summarize(run(), xml);
    if (!s.junit.available) throw new Error('report expected');
    expect(s.junit.flows.map((f) => f.name)).toEqual([
      '👩\u200d💻 login',
      'می\u200cخواهم',
      'a & b',
    ]);
    expect(s.verdict).toBe('passed');
  });

  it.each([
    'a&#x200B;b',
    'a&#x200E;b',
    'a&#xFEFF;b',
    'a&#x202A;b',
    'a&#x2066;b',
    'a&#x2028;b',
  ])('refuses %s', (name) => {
    expect(kind(wrap(`<testcase name="${name}"/>`))).toBe('malformed');
  });

  it('refuses a testcase without a name', () => {
    expect(kind(wrap('<testcase/>'))).toBe('malformed');
    expect(kind(wrap('<testcase name=""/>'))).toBe('malformed');
  });
});

describe('expected flows at scale', () => {
  it('matches 256 entries against 24,000 testcases of the same name in under 3 s', () => {
    const xml = wrap('<testcase name="a"/>'.repeat(24_000));
    expect(xml.length).toBeLessThan(512 * 1024);
    const started = performance.now();
    const s = summarize(run(), xml, {
      expectedFlows: Array.from({ length: 256 }, () => 'a'),
    });
    expect(s.verdict).toBe('passed');
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('finds the matching when entries contend for few testcases', () => {
    const entries = Array.from({ length: 200 }, (_v, i) => [
      `n${i}`,
      `n${i + 1}`,
    ]);
    const xml = wrap(
      Array.from({ length: 201 }, (_v, i) => `<testcase name="n${i}"/>`).join(
        '',
      ),
    );
    const started = performance.now();
    expect(summarize(run(), xml, { expectedFlows: entries }).verdict).toBe(
      'passed',
    );
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('refuses more than 256 entries or 16 names per entry', () => {
    const xml = wrap('<testcase name="a"/>');
    expect(() =>
      summarize(run(), xml, {
        expectedFlows: Array.from({ length: 5000 }, () => 'a'),
      }),
    ).toThrow(TapflowRunError);
    expect(() =>
      summarize(run(), xml, {
        expectedFlows: [Array.from({ length: 50 }, (_v, i) => `a${i}`)],
      }),
    ).toThrow(TapflowRunError);
  });
});

describe('contention keeps the assignment consistent', () => {
  it('does not give one testcase to two entries after a swap', () => {
    const xml = wrap(
      '<testcase name="a"/><testcase name="b"/><testcase name="c"/>',
    );
    const s = summarize(run(), xml, {
      expectedFlows: [['a', 'b', 'c'], ['a'], ['a']],
    });
    expect(s.verdict).toBe('error');
    expect(s.hint).toMatch(/a/);
    expect(
      summarize(run(), xml, { expectedFlows: [['a', 'b', 'c'], ['a']] })
        .verdict,
    ).toBe('passed');
  });
});

describe('redactAll', () => {
  const A = 'tflw_pat_AaaaaaaaaaaaA1';
  const B = 'tflw_pat_BbbbbbbbbbbbB2';
  it('masks each list with its own secrets and refuses an empty or oversized list', () => {
    expect(redactAll(`x ${A}`, [A])).toBe('x ***');
    expect(redactAll(`x ${B}`, [A, B])).toBe('x ***');
    expect(redactAll(`x ${B}`, [A])).toContain('Bbbbbbbb');
    expect(() => redactAll('x', [])).toThrow(TapflowRunError);
    expect(() => redactAll('x', [A, ''])).toThrow(TapflowRunError);
    expect(() =>
      redactAll(
        'x',
        Array.from({ length: MAX_SECRETS + 2 }, (_v, i) => `${A}${i}`),
      ),
    ).toThrow(TapflowRunError);
  });
});

describe('options.secrets are validated and counted without the run token', () => {
  const xml = wrap('<testcase name="a"/>');
  it.each([
    'x',
    'short',
    'has space here',
    'tflw\u00adpat_abcdefgh',
    'tflw_pat\u0301_abcdefgh',
    'a'.repeat(513),
  ])('refuses the secret %j', (secret) => {
    expect(() => summarize(run(), xml, { secrets: [secret] })).toThrow(
      TapflowRunError,
    );
  });
  it('takes 8 listed secrets together with the run token and refuses 9', () => {
    const eight = Array.from(
      { length: MAX_SECRETS },
      (_v, i) => `tflw_pat_secret${i}0000`,
    );
    expect(summarize(run(), xml, { secrets: eight }).verdict).toBe('passed');
    expect(() =>
      summarize(run(), xml, { secrets: [...eight, 'tflw_pat_secret800000'] }),
    ).toThrow(TapflowRunError);
  });
});

describe('summarize with many secrets and many testcases', () => {
  it('summarises a 500 KB report with 5 secrets in under 3 s (0.9 s was seen on a CPU-starved machine)', () => {
    let body = '';
    for (let i = 0; body.length < 495_000; i += 1)
      body +=
        i % 50 === 0
          ? `<testcase name="flow_${i}"><skipped message="s${i}"/></testcase>`
          : `<testcase name="flow_${i}"/>`;
    const xml = wrap(body);
    expect(xml.length).toBeLessThan(512 * 1024);
    const secrets = Array.from(
      { length: 4 },
      (_v, i) => `tflw_pat_Extra${i}Secret${i}xyz`,
    );
    const started = performance.now();
    const s = summarize(run(), xml, { secrets });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(s.verdict).toBe('passed');
  });
});

/**
 * Wall-clock bounds alone are flaky on a loaded machine (a 500 ms bound failed at 0.9 s), so the scaling is checked
 * as well: the best of five runs at twice the input must take under 3.2 times the best at the base input. A linear
 * summary gives about 2, a quadratic regression about 4 or more; the minimum of several runs removes scheduler noise.
 * The report cap (512 KB) bounds how far the input can grow, so the base is half of it.
 */
describe('summarize scales linearly with the report', () => {
  const best = (fn: () => void): number => {
    let min = Infinity;
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      fn();
      min = Math.min(min, performance.now() - started);
    }
    return min;
  };
  const cases = (n: number): string => wrap('<testcase name="a"/>'.repeat(n));

  it('with 256 expected entries', () => {
    const expectedFlows = Array.from({ length: 256 }, () => 'a');
    const at = (n: number) => {
      const xml = cases(n);
      return best(() => summarize(run(), xml, { expectedFlows }));
    };
    at(2_000);
    expect(at(24_000) / at(12_000)).toBeLessThan(3.2);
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
    const at = (bytes: number) => {
      const xml = body(bytes);
      return best(() => summarize(run(), xml, { secrets }));
    };
    at(50_000);
    expect(at(480_000) / at(240_000)).toBeLessThan(3.2);
  });
});
