import { describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secret-of.js';

import {
  JunitParseError,
  MAX_JUNIT_BYTES,
  parseJunitReport,
  summarize,
  type RunResult,
} from '../src/index.js';

const wrap = (body: string, attrs = ''): string =>
  `<testsuites><testsuite ${attrs}>${body}</testsuite></testsuites>`;
const ok: RunResult = rememberSecret(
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
  'tflw_pat_testsecret0000',
);
const kind = (xml: string): unknown => {
  try {
    parseJunitReport(xml);
  } catch (error) {
    return error instanceof JunitParseError ? error.kind : 'other';
  }
  return 'none';
};
const timed = (xml: string): number => {
  const started = performance.now();
  try {
    parseJunitReport(xml);
  } catch (error) {
    expect(error).toBeInstanceOf(JunitParseError);
  }
  return performance.now() - started;
};

describe('attribute scanner performance', () => {
  it.each([
    [
      'one huge attribute name',
      `<testsuite ${'a'.repeat(MAX_JUNIT_BYTES - 20)}`,
    ],
    ['an unclosed quote', `<testsuite a="${'b'.repeat(MAX_JUNIT_BYTES - 20)}`],
    [
      'many attributes',
      `<testsuite ${'a="1" '.repeat(Math.floor(MAX_JUNIT_BYTES / 6) - 4)}`,
    ],
    ['many tags without a close', '<a '.repeat(MAX_JUNIT_BYTES / 3 - 2)],
    [
      'many ampersands',
      `<testsuite><testcase name="${'&'.repeat(MAX_JUNIT_BYTES - 100)}"/></testsuite>`,
    ],
    [
      'a long reference-like run',
      `<testsuite><testcase name="${'&#1'.repeat(150_000)}"/></testsuite>`,
    ],
  ])('finishes %s at the size cap in under 300 ms', (_n, xml) => {
    expect(timed(xml)).toBeLessThan(300);
  });

  it('limits a tag to 8 KB outside quotes, a value to 64 KB and 64 attributes', () => {
    expect(kind(wrap(`<testcase name="a" ${'z'.repeat(9000)}/>`))).toBe(
      'malformed',
    );
    expect(kind(wrap(`<testcase name="a"${' '.repeat(9000)}/>`))).toBe(
      'malformed',
    );
    expect(kind(wrap(`<testcase name="${'x'.repeat(70_000)}"/>`))).toBe(
      'malformed',
    );
    const many = Array.from({ length: 65 }, (_v, i) => `a${i}="1"`).join(' ');
    expect(kind(wrap(`<testcase ${many}/>`))).toBe('malformed');
    const sixtyFour = Array.from({ length: 64 }, (_v, i) => `a${i}="1"`).join(
      ' ',
    );
    expect(
      kind(
        wrap(
          `<testcase name="a" ${sixtyFour.slice(sixtyFour.indexOf(' ') + 1)}/>`,
        ),
      ),
    ).toBe('none');
  });
});

describe('a forged report cannot change the verdict', () => {
  it.each(['1234567890', ' 1', '1.0', '+1', '1e1', '0x1', '-1', '', '１'])(
    'refuses failures="%s" as a count',
    (value) => {
      expect(kind(wrap('<testcase name="a"/>', `failures="${value}"`))).toBe(
        'malformed',
      );
    },
  );

  it('refuses a repeated attribute, upper-case known names and unquoted values', () => {
    expect(
      kind(wrap('<testcase name="a"/>', 'failures="0" failures="1"')),
    ).toBe('malformed');
    expect(kind(wrap('<testcase name="a"/>', 'FAILURES="1"'))).toBe(
      'malformed',
    );
    expect(kind(wrap('<testcase NAME="a"/>'))).toBe('malformed');
    expect(kind(wrap('<testcase name=a/>'))).toBe('malformed');
    expect(kind(wrap('<testcase name="a"time="1"/>'))).toBe('malformed');
  });

  it('treats a namespaced failure or error as a failure', () => {
    const report = parseJunitReport(
      wrap('<testcase name="a"><x:failure message="m"/></testcase>'),
    );
    expect(report.flows[0]?.status).toBe('failed');
    const stray = parseJunitReport(
      wrap('<x:error message="m"/><testcase name="a"/>'),
    );
    expect(stray.suiteFailures).toBe(1);
  });

  it('refuses a testcase outside any testsuite', () => {
    expect(kind('<testcase name="a"/>')).toBe('malformed');
    expect(kind('<testsuites><testcase name="a"/></testsuites>')).toBe('none');
  });

  it('flags a tests attribute higher than the testcases, accepts a lower one', () => {
    expect(kind(wrap('<testcase name="a"/>', 'tests="3"'))).toBe(
      'inconsistent',
    );
    expect(
      kind(wrap('<testcase name="a"/><testcase name="a"/>', 'tests="1"')),
    ).toBe('none');
    const root =
      '<testsuites tests="3"><testsuite tests="1"><testcase name="a"/></testsuite></testsuites>';
    expect(kind(root)).toBe('inconsistent');
    const sum =
      '<testsuites tests="2"><testsuite tests="1"><testcase name="a"/></testsuite><testsuite><testcase name="b"/></testsuite></testsuites>';
    expect(kind(sum)).toBe('none');
  });

  it('takes the worse of a root failure count and its children', () => {
    const root =
      '<testsuites failures="2"><testsuite><testcase name="a"/></testsuite></testsuites>';
    expect(parseJunitReport(root).suiteFailures).toBe(1);
    expect(summarize(ok, root).verdict).toBe('failed');
  });

  it('reports a missing flow when the caller names the flows it asked for', () => {
    const xml = wrap('<testcase name="login"/>');
    expect(summarize(ok, xml).verdict).toBe('passed');
    const s = summarize(ok, xml, { expectedFlows: ['login', 'pay', 'refund'] });
    expect(s.verdict).toBe('error');
    expect(s.hint).toMatch(/pay, refund/);
    expect(
      summarize(ok, xml, { expectedFlows: [['Login flow', 'login']] }).verdict,
    ).toBe('passed');
    expect(
      summarize(ok, wrap('<testcase name="login"><skipped/></testcase>'), {
        expectedFlows: ['login'],
      }).verdict,
    ).toBe('error');
  });

  it('one testcase for three flows is an error, not a pass', () => {
    const s = summarize(ok, wrap('<testcase name="a"/>', 'tests="3"'), {
      expectedFlows: ['a', 'b', 'c'],
    });
    expect(s.verdict).toBe('error');
    expect(s.junit.available).toBe(false);
  });
});

describe('text in a report is cleaned', () => {
  it('drops newlines, C1 controls and bidi overrides from names and messages', () => {
    const xml = wrap(
      '<testcase name="a"><failure message="m&#13;&#10;::warn&#x9b;&#x202e;ing::y"/></testcase>',
    );
    const [flow] = parseJunitReport(xml).flows;
    expect(flow?.message).toBe('m::warning::y');
  });
});
