import { describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secret-of.js';

import {
  JunitParseError,
  parseJunitReport,
  summarize,
  type RunResult,
} from '../src/index.js';

const kind = (xml: string): string => {
  try {
    parseJunitReport(xml);
    return 'ok';
  } catch (error) {
    return error instanceof JunitParseError ? error.kind : 'other';
  }
};
const wrap = (inner: string): string => `<testsuite>${inner}</testsuite>`;
const run: RunResult = rememberSecret(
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

describe('comments must be well formed', () => {
  it('does not let an invalid comment hide a failure', () => {
    const xml =
      '<testsuite tests="1"><!--><testcase name="a"><failure/></testcase><!-- --><testcase name="b"/></testsuite>';
    expect(kind(xml)).toBe('malformed');
    expect(summarize(run, xml).verdict).toBe('error');
  });

  it.each(['<!--->', '<!-- a -- b -->', '<!-- a --->', '<!-->x-->'])(
    'refuses %s',
    (comment) => {
      expect(kind(wrap(`${comment}<testcase name="a"/>`))).toBe('malformed');
    },
  );

  it.each(['<!---->', '<!-- fine - dash -->', '<!-- a -->'])(
    'accepts %s',
    (comment) => {
      expect(kind(wrap(`${comment}<testcase name="a"/>`))).toBe('ok');
    },
  );
});

describe('testcase names are never normalised', () => {
  it.each([
    '<testcase name="lo&#x200B;gin"/>',
    '<testcase name="lo&#1;gin"/>',
    '<testcase name="  login  "/>',
    '<testcase name="login&#10;"/>',
    '<testcase name="a&#x202e;b"/>',
  ])('refuses %s', (testcase) => {
    expect(kind(wrap(testcase))).toBe('malformed');
  });

  it('keeps a plain name exactly and a long one whole', () => {
    const long = 'n'.repeat(900);
    expect(
      parseJunitReport(wrap(`<testcase name="${long}"/>`)).flows[0]?.name,
    ).toBe(long);
  });
});

describe('long failure messages keep the per-flow detail', () => {
  it.each([9000, 70_000])('a %i-character message', (length) => {
    const xml = wrap(
      `<testcase name="a"><failure message="${'m'.repeat(length)}"/></testcase><testcase name="b"/>`,
    );
    const report = parseJunitReport(xml);
    expect(report.flows.map((f) => f.status)).toEqual(['failed', 'passed']);
    expect(report.flows[0]?.message?.length).toBeLessThan(510);
    expect(
      summarize(
        rememberSecret(
          { ...run, outcome: 'failed', exitCode: 1 },
          'tflw_pat_testsecret0000',
        ),
        xml,
      ).counts.failed,
    ).toBe(1);
  });

  it('refuses a name or other value over 64 KB', () => {
    expect(kind(wrap(`<testcase name="${'x'.repeat(70_000)}"/>`))).toBe(
      'malformed',
    );
  });
});
