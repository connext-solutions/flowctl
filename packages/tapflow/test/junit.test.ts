import { describe, expect, it } from 'vitest';
import { JunitParseError, MAX_JUNIT_BYTES, parseJunit } from '../src/index.js';

const suite = (body: string): string =>
  `<?xml version="1.0"?><testsuites><testsuite name="s">${body}</testsuite></testsuites>`;

describe('parseJunit', () => {
  it('reads passed, failed, errored and skipped flows with durations', () => {
    const xml = suite(`
      <testcase name="login" classname="flows" time="1.234"/>
      <testcase name="checkout" time="2"><failure message="Element &quot;Pay&quot; not visible" type="AssertionError">trace</failure></testcase>
      <testcase name="boot"><error type="DeviceError"><![CDATA[no device]]></error></testcase>
      <testcase name="later"><skipped/></testcase>`);
    expect(parseJunit(xml)).toEqual([
      { name: 'login', classname: 'flows', status: 'passed', durationMs: 1234 },
      {
        name: 'checkout',
        status: 'failed',
        message: 'Element "Pay" not visible',
        durationMs: 2000,
      },
      { name: 'boot', status: 'error', message: 'DeviceError' },
      { name: 'later', status: 'skipped' },
    ]);
  });

  it('takes the first text line when a failure has no message attribute', () => {
    const [flow] = parseJunit(
      suite(
        '<testcase name="a"><failure>first line\nsecond</failure></testcase>',
      ),
    );
    expect(flow).toMatchObject({ status: 'failed', message: 'first line' });
  });

  it('lets the worst child status win', () => {
    const [flow] = parseJunit(
      suite(
        '<testcase name="a"><failure message="f"/><error message="e"/></testcase>',
      ),
    );
    expect(flow).toMatchObject({ status: 'error', message: 'e' });
  });

  it('refuses a DOCTYPE or entity declaration', () => {
    const bomb =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><testsuite><testcase name="&b;"/></testsuite>';
    expect(() => parseJunit(bomb)).toThrow(
      expect.objectContaining({ kind: 'doctype' }),
    );
    expect(() => parseJunit('<!doctype x><testsuite/>')).toThrow(
      JunitParseError,
    );
  });

  it('does not expand custom entities and decodes numeric references', () => {
    const [flow] = parseJunit(
      suite('<testcase name="a&custom;&#65;&#x42;&#0;"/>'),
    );
    expect(flow?.name).toBe('a&custom;AB');
  });

  it('refuses oversized input', () => {
    expect(() => parseJunit(' '.repeat(MAX_JUNIT_BYTES + 1))).toThrow(
      expect.objectContaining({ kind: 'too_large' }),
    );
  });

  it('reports malformed and empty reports', () => {
    expect(() =>
      parseJunit(suite('<testcase name="a"><testcase name="b"/>')),
    ).toThrow(expect.objectContaining({ kind: 'malformed' }));
    expect(() => parseJunit(suite('<testcase name="a">'))).toThrow(
      expect.objectContaining({ kind: 'malformed' }),
    );
    expect(() => parseJunit('<testsuites/>')).toThrow(
      expect.objectContaining({ kind: 'no_testcases' }),
    );
    expect(() => parseJunit('not xml')).toThrow(
      expect.objectContaining({ kind: 'no_testcases' }),
    );
  });

  it('strips control characters and cuts long messages', () => {
    const long = 'x'.repeat(2000);
    const [flow] = parseJunit(
      suite(`<testcase name="ab"><failure message="a&#7;${long}"/></testcase>`),
    );
    expect(flow?.message?.startsWith('axx')).toBe(true);
    expect(flow?.message?.length).toBeLessThan(510);
  });

  it('stays fast on a hostile input of many unclosed tags', () => {
    const started = Date.now();
    expect(() => parseJunit(`<testcase name="a">`.repeat(50_000))).toThrow(
      JunitParseError,
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
