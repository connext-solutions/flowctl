import { describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secret-of.js';
import { type RunResult, summarize } from '../src/index.js';

const TOKEN = 'tflw_pat_testsecret0000';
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
    TOKEN,
  );
const A = '/r/flows/a.yaml';
const B = '/r/flows/b.yaml';
const xml = (cases: [string, string | null][]): string =>
  `<testsuites><testsuite>${cases
    .map(
      ([n, c]) =>
        `<testcase name="${n}"${c === null ? '' : ` classname="${c}"`}/>`,
    )
    .join('')}</testsuite></testsuites>`;
const verdict = (
  cases: [string, string | null][],
  by: 'classname' | 'name-or-classname' = 'classname',
) =>
  summarize(run(), xml(cases), {
    expectedFlows: [[A], [B]],
    matchBy: by,
  });

describe('matchBy classname', () => {
  it('is not fooled by a testcase whose name is another flow path (A never ran)', () => {
    const s = verdict([
      [A, B],
      [A, B],
    ]);
    expect(s.verdict).toBe('error');
    expect(s.hint).toContain(A);
  });

  it('is not fooled by the mirrored report either', () => {
    expect(
      verdict([
        ['b', B],
        [A, B],
      ]).verdict,
    ).toBe('error');
  });

  it('the same report passes under the default name-or-classname match, which is why the mode exists', () => {
    expect(
      verdict(
        [
          [A, B],
          [A, B],
        ],
        'name-or-classname',
      ).verdict,
    ).toBe('passed');
  });

  it('fails closed when any testcase has no classname, in either position', () => {
    for (const cases of [
      [
        ['a', A],
        ['b', null],
      ],
      [
        ['a', null],
        ['b', B],
      ],
    ] as [string, string | null][][]) {
      const s = verdict(cases);
      expect(s.verdict).toBe('error');
      expect(s.hint).toContain('does not name every flow by its path');
    }
  });

  it('passes when each flow has its own testcase, a retry of the right flow, or a YAML name', () => {
    expect(
      verdict([
        ['a', A],
        ['b', B],
      ]).verdict,
    ).toBe('passed');
    expect(
      verdict([
        ['a', A],
        ['a', A],
        ['b', B],
      ]).verdict,
    ).toBe('passed');
    expect(
      verdict([
        ['Sign in', A],
        ['Pay', B],
      ]).verdict,
    ).toBe('passed');
  });

  it('a retry of one flow does not stand in for the other', () => {
    expect(
      verdict([
        ['a', A],
        ['a', A],
      ]).verdict,
    ).toBe('error');
  });
});
