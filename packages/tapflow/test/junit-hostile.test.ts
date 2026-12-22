import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  JunitParseError,
  MAX_JUNIT_BYTES,
  parseJunit,
  parseJunitReport,
  readJunitFile,
} from '../src/index.js';

const suite = (body: string, attrs = ''): string =>
  `<testsuites><testsuite ${attrs}>${body}</testsuite></testsuites>`;
const pad = (unit: string): string =>
  unit.repeat(Math.floor(MAX_JUNIT_BYTES / unit.length));

describe('parseJunitReport hostile input', () => {
  it.each([
    ['unclosed tags', '<a '],
    ['unclosed tags with a quote', '<a b="'],
    ['processing instructions', '<?'],
    ['comments', '<!--'],
    ['CDATA', '<![CDATA['],
    ['tag openers', '<'],
    ['nested names', '<a<a<a'],
    ['attributes', `<testcase ${'a="1" '.repeat(10)}`],
  ])('finishes %s at the size cap in under 500 ms', (_name, unit) => {
    const started = performance.now();
    expect(() => parseJunitReport(pad(unit))).toThrow(JunitParseError);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('finishes a long whitespace attribute run quickly', () => {
    const xml = `<testsuite><testcase name${' '.repeat(MAX_JUNIT_BYTES - 60)}`;
    const started = performance.now();
    expect(() => parseJunitReport(xml)).toThrow(JunitParseError);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('parses a maximum size valid report in under 500 ms', () => {
    const one = '<testcase name="a" time="1"/>';
    const xml = suite(
      one.repeat(Math.floor((MAX_JUNIT_BYTES - 100) / one.length)),
    );
    const started = performance.now();
    expect(parseJunit(xml).length).toBeGreaterThan(10_000);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('refuses a DOCTYPE or ENTITY only outside comments and CDATA', () => {
    expect(() =>
      parseJunit('<!DOCTYPE x><testsuite><testcase name="a"/></testsuite>'),
    ).toThrow(expect.objectContaining({ kind: 'doctype' }));
    expect(() =>
      parseJunit('<!ENTITY a "b"><testsuite><testcase name="a"/></testsuite>'),
    ).toThrow(expect.objectContaining({ kind: 'doctype' }));
    const flows = parseJunit(
      suite(
        '<!-- <!DOCTYPE x> --><testcase name="a"><failure><![CDATA[<!DOCTYPE html><html>]]></failure></testcase>',
      ),
    );
    expect(flows).toEqual([
      { name: 'a', status: 'failed', message: '<!DOCTYPE html><html>' },
    ]);
  });

  it('keeps CDATA markers out of messages', () => {
    const [flow] = parseJunit(
      suite('<testcase name="a"><error><![CDATA[boom]]></error></testcase>'),
    );
    expect(flow?.message).toBe('boom');
  });

  it('counts failures and errors stated outside a testcase', () => {
    expect(
      parseJunitReport(suite('<error message="setup"/><testcase name="a"/>'))
        .suiteFailures,
    ).toBe(1);
    expect(
      parseJunitReport(suite('<testcase name="a"/>', 'failures="2"'))
        .suiteFailures,
    ).toBe(1);
    expect(
      parseJunitReport(suite('<testcase name="a"/>', 'errors="1"'))
        .suiteFailures,
    ).toBe(1);
    expect(
      parseJunitReport(suite('<testcase name="a"/>', 'failures="0" errors="0"'))
        .suiteFailures,
    ).toBe(0);
    const root =
      '<testsuites errors="1"><testsuite><testcase name="a"/></testsuite></testsuites>';
    expect(parseJunitReport(root).suiteFailures).toBe(1);
  });

  it('cross-checks the tests attribute of a leaf suite', () => {
    expect(() =>
      parseJunit(suite('<testcase name="a"/>', 'tests="3"')),
    ).toThrow(expect.objectContaining({ kind: 'inconsistent' }));
    expect(
      parseJunit(
        suite('<testcase name="a"/><testcase name="a"/>', 'tests="2"'),
      ),
    ).toHaveLength(2);
    const nested =
      '<testsuites tests="1"><testsuite tests="1"><testsuite tests="1"><testcase name="a"/></testsuite></testsuite></testsuites>';
    expect(parseJunit(nested)).toHaveLength(1);
  });

  it('refuses a truncated report and a stray close', () => {
    expect(() => parseJunit('<testsuite><testcase name="a"/>')).toThrow(
      expect.objectContaining({ kind: 'malformed' }),
    );
    expect(
      parseJunit('</testsuite><testsuite><testcase name="a"/></testsuite>'),
    ).toHaveLength(1);
  });
});

describe('readJunitFile', () => {
  it('reads a small file, returns undefined for a missing one, and refuses big or non-regular ones', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tapflow-junit-'));
    try {
      const file = join(dir, 'a.xml');
      await writeFile(file, '<x/>');
      expect(await readJunitFile(file)).toBe('<x/>');
      expect(await readJunitFile(join(dir, 'none.xml'))).toBeUndefined();
      const big = join(dir, 'big.xml');
      await writeFile(big, Buffer.alloc(MAX_JUNIT_BYTES + 1, 0x20));
      await expect(readJunitFile(big)).rejects.toMatchObject({
        kind: 'too_large',
      });
      await expect(readJunitFile(dir)).rejects.toMatchObject({
        kind: 'unreadable',
      });
      await symlink(file, join(dir, 'link.xml'));
      await expect(readJunitFile(join(dir, 'link.xml'))).rejects.toMatchObject({
        kind: 'unreadable',
      });
      execFileSync('mkfifo', [join(dir, 'pipe.xml')]);
      const started = Date.now();
      await expect(readJunitFile(join(dir, 'pipe.xml'))).rejects.toMatchObject({
        kind: 'unreadable',
      });
      expect(Date.now() - started).toBeLessThan(500);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
