import { describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secret-of.js';

import {
  JunitParseError,
  parseJunit,
  summarize,
  type RunResult,
  type SummarizeOptions,
} from '../src/index.js';

const TOKEN = 'tflw_pat_testsecret0000';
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
    TOKEN,
  );
const wrap = (inner: string, root = ''): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites${root}>${inner}</testsuites>`;
const suite = (name: string, inner: string): string =>
  `<testsuite name="${name}">${inner}</testsuite>`;
const ok = (name: string, classname: string): string =>
  `<testcase name="${name}" classname="${classname}" time="1.500"/>`;
const sum = (xml: string, options: SummarizeOptions = {}, patch = {}) =>
  summarize(run(patch), xml, options);

/** Shapes below are as observed in Tapflow 0.37.0 source (flow-runner junit.ts), unconfirmed against a live run. */
const SINGLE = wrap(
  suite(
    'tapflow-flows',
    `<testcase name="Sign in" classname="flows/login.yaml" time="4.100"/>` +
      `<testcase name="pay" classname="flows/pay.yaml" time="5.200"><failure message="tap Pay: not found">step 3 failed</failure></testcase>` +
      `<testcase name="logout" classname="flows/logout.yaml" time="0.000"><skipped message="skipped"/></testcase>`,
  ),
  ' tests="3" failures="1" skipped="1" time="12.345"',
);
const PARALLEL = wrap(
  suite('tapflow-flows (iPhone 15)', ok('login', 'flows/login.yaml')) +
    suite(
      'tapflow-flows (skipped)',
      `<testcase name="logout" classname="flows/logout.yaml" time="0.000"><skipped message="skipped"/></testcase>`,
    ) +
    suite(
      'tapflow-flows (not run)',
      `<testcase name="pay" classname="flows/pay.yaml" time="0.000"><error message="not run: no device was left to run it"/></testcase>`,
    ),
  ' tests="3" errors="1" skipped="1" time="2.000"',
);

describe('report shapes written by Tapflow', () => {
  it('single device: passed, failed and skipped testcases keep name and classname', () => {
    const s = sum(SINGLE, {}, { outcome: 'failed', exitCode: 1 });
    expect(s.verdict).toBe('failed');
    expect(s.counts).toEqual({ passed: 1, failed: 1, error: 0, skipped: 1 });
    expect(s.junit.available && s.junit.flows[0]).toMatchObject({
      name: 'Sign in',
      classname: 'flows/login.yaml',
      durationMs: 4100,
    });
  });

  it('a failed flow fails the run even when the process exited 0', () => {
    expect(sum(SINGLE).verdict).toBe('failed');
  });

  it('parallel layout: an <error/> in a "(not run)" suite fails the run', () => {
    const s = sum(PARALLEL);
    expect(s.verdict).toBe('failed');
    expect(s.counts).toEqual({ passed: 1, failed: 0, error: 1, skipped: 1 });
  });

  it('parallel layout: a "(skipped)" testcase is skipped, never passed', () => {
    const xml = wrap(
      suite('tapflow-flows (iPhone 15)', ok('login', 'flows/login.yaml')) +
        suite(
          'tapflow-flows (skipped)',
          `<testcase name="logout" classname="flows/logout.yaml"><skipped message="skipped"/></testcase>`,
        ),
      ' tests="2" skipped="1" time="1.5"',
    );
    expect(sum(xml).verdict).toBe('passed');
    expect(sum(xml).counts.skipped).toBe(1);
    expect(
      sum(xml, { expectedFlows: [['logout', 'flows/logout.yaml']] }).verdict,
    ).toBe('error');
  });

  it('root counts: skipped without errors, with errors, and a decimal time', () => {
    for (const root of [
      ' tests="1" failures="0" skipped="0" time="12.345"',
      ' tests="1" failures="0" errors="0" skipped="0" time="12.345"',
    ])
      expect(
        sum(wrap(suite('tapflow-flows', ok('a', 'a.yaml')), root)).verdict,
      ).toBe('passed');
    expect(parseJunit(wrap(suite('s', ok('a', 'a.yaml'))))[0]?.durationMs).toBe(
      1500,
    );
  });
});

describe('expectedFlows match the name or the classname', () => {
  const custom = wrap(
    suite('tapflow-flows', ok('Sign in', '/abs/flows/login.yaml')),
  );

  it('a flow with its own name: is matched by its path', () => {
    const entry = [['login', '/abs/flows/login.yaml']];
    expect(sum(custom, { expectedFlows: entry }).verdict).toBe('passed');
    expect(sum(custom, { expectedFlows: [['login']] }).verdict).toBe('error');
    expect(sum(custom, { expectedFlows: [['Sign in', 'x']] }).verdict).toBe(
      'passed',
    );
  });

  it('the path is compared exactly: relative is not absolute, case matters', () => {
    for (const path of [
      'flows/login.yaml',
      '/abs/flows/Login.yaml',
      '/abs/flows/login.yaml/',
    ])
      expect(sum(custom, { expectedFlows: [['login', path]] }).verdict).toBe(
        'error',
      );
  });

  it('a skipped, failed or errored testcase is not matched through its classname', () => {
    for (const body of [
      '<skipped/>',
      '<failure message="x"/>',
      '<error message="x"/>',
    ]) {
      const xml = wrap(
        suite(
          'tapflow-flows',
          ok('other', 'o.yaml') +
            `<testcase name="Sign in" classname="/abs/l.yaml">${body}</testcase>`,
        ),
      );
      const s = sum(xml, { expectedFlows: [['l', '/abs/l.yaml']] });
      expect(s.verdict).not.toBe('passed');
    }
  });

  it('a duplicate classname (a retry) needs one passed testcase per entry', () => {
    const twice = wrap(
      suite('tapflow-flows', ok('a', 'f/a.yaml') + ok('a', 'f/a.yaml')),
    );
    const entries = [
      ['a', 'f/a.yaml'],
      ['a2', 'f/a.yaml'],
    ];
    expect(sum(twice, { expectedFlows: entries }).verdict).toBe('passed');
    const once = wrap(suite('tapflow-flows', ok('a', 'f/a.yaml')));
    const s = sum(once, { expectedFlows: entries });
    expect(s.verdict).toBe('error');
    expect(s.hint).toContain('a2');
  });

  it('a testcase that matches another flow by name does not take its place', () => {
    const xml = wrap(
      suite(
        'tapflow-flows',
        ok('login', '/abs/login.yaml') +
          `<testcase name="login" classname="/abs/other.yaml"><skipped/></testcase>`,
      ),
    );
    const s = sum(xml, {
      expectedFlows: [
        ['login', '/abs/login.yaml'],
        ['pay', '/abs/pay.yaml'],
      ],
    });
    expect(s.hint).toContain('pay');
    expect(s.hint).not.toContain('login');
    const same = sum(xml, {
      expectedFlows: [
        ['login', '/abs/login.yaml'],
        ['login', '/abs/other.yaml'],
      ],
    });
    expect(same.verdict).toBe('error');
  });

  it('two flows with one custom name need two passed testcases', () => {
    const one = wrap(
      suite(
        'tapflow-flows',
        ok('Login', '/abs/a.yaml') +
          `<testcase name="Login" classname="/abs/b.yaml"><skipped/></testcase>`,
      ),
    );
    const s = sum(one, {
      expectedFlows: [
        ['a', 'Login', '/abs/a.yaml'],
        ['b', 'Login', '/abs/b.yaml'],
      ],
    });
    expect(s.verdict).toBe('error');
  });

  it('re-routes across the two keys: the name of one entry frees the path of another', () => {
    const xml = wrap(
      suite('tapflow-flows', ok('x', '/abs/a.yaml') + ok('a', '/abs/b.yaml')),
    );
    const entries = [['a', '/abs/a.yaml'], ['/abs/b.yaml']];
    expect(sum(xml, { expectedFlows: entries }).verdict).toBe('passed');
    expect(sum(xml, { expectedFlows: [...entries, ['x']] }).verdict).toBe(
      'error',
    );
  });
});

describe('classname rules', () => {
  const one = (attrs: string): string =>
    wrap(suite('s', `<testcase name="a" ${attrs}/>`));
  const code = (xml: string): string | undefined => {
    try {
      parseJunit(xml);
    } catch (error) {
      return error instanceof JunitParseError ? error.kind : 'other';
    }
    return undefined;
  };

  it('is optional: absent and empty give none', () => {
    expect(parseJunit(one(''))[0]).not.toHaveProperty('classname');
    expect(parseJunit(one('classname=""'))[0]).not.toHaveProperty('classname');
  });

  it('allows a long path with slashes up to 4096 characters', () => {
    const path = `/${'d/'.repeat(2047)}x`;
    expect(path.length).toBe(4096);
    expect(parseJunit(one(`classname="${path}"`))[0]?.classname).toBe(path);
    expect(code(one(`classname="${path}x"`))).toBe('malformed');
  });

  it('refuses surrounding white space, control, bidi and zero-width characters', () => {
    for (const value of [
      ' a.yaml',
      'a.yaml ',
      'a&#x1;.yaml',
      'a&#x202E;.yaml',
      'a&#x200B;.yaml',
      'a&#x0A;.yaml',
    ])
      expect(code(one(`classname="${value}"`))).toBe('malformed');
    expect(code(one('classname="a&#x200D;.yaml"'))).toBeUndefined();
  });

  it('stands in for a missing name', () => {
    const flow = parseJunit(
      wrap(suite('s', '<testcase classname="f/a.yaml"/>')),
    )[0];
    expect(flow).toMatchObject({ name: 'f/a.yaml', classname: 'f/a.yaml' });
  });

  it('is masked in the summary like a name', () => {
    const xml = wrap(suite('s', ok('a', `/home/${TOKEN}/a.yaml`)));
    expect(JSON.stringify(sum(xml))).not.toContain(TOKEN);
  });
});

describe('hint labels', () => {
  it('are cleaned and cut by whole characters', () => {
    const long = '😀'.repeat(150);
    const s = sum(wrap(suite('s', ok('a', 'a.yaml'))), {
      expectedFlows: [[`${long}\u202e`, 'x']],
    });
    expect(() => encodeURIComponent(s.hint ?? '')).not.toThrow();
    expect(s.hint).toContain(`${'😀'.repeat(100)}...`);
    expect(s.hint).not.toContain('\u202e');
  });
});
