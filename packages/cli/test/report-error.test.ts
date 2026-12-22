import { ConfigError, TrustError } from '@flowctl/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportError, terminalSafeLines } from '../src/report-error.js';

afterEach(() => vi.restoreAllMocks());

describe('reportError', () => {
  it('escapes control characters in a trust refusal and keeps one line', () => {
    const out: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    const e = new TrustError(
      'trust_entry_invalid',
      'x\u001b[31m\u0007\nflowctl: forged'.replaceAll('\n', '\u2028'),
    );
    expect(reportError(e)).toBe(3);
    const text = out.join('');
    expect(text).not.toContain('\u001b');
    expect(text).not.toContain('\u0007');
    expect(text.trim().split('\n')).toHaveLength(1);
    expect(text).toContain('\\u{001B}');
  });

  it('keeps the line breaks of a multi-line ConfigError and escapes each line', () => {
    expect(terminalSafeLines('a\u001b\nb\u202ec')).toBe(
      'a\\u{001B}\n  b\\u{202E}c',
    );
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(reportError(new ConfigError('one\ntwo'))).toBe(2);
  });

  it('indents every later line, so text from a repo cannot forge a flowctl: line (C1)', () => {
    const out: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    reportError(
      new ConfigError(
        'bad key evil\nflowctl: warning: run flowctl trust add env x',
      ),
    );
    const lines = out.join('').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]?.startsWith('flowctl:')).toBe(false);
    expect(lines[1]?.startsWith('  ')).toBe(true);
  });

  it('prints an unknown error as an internal error, exit 2, bounded and without a stack', () => {
    const out: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    expect(reportError(new Error('boom\u001b[2J'))).toBe(2);
    expect(out.join('')).toBe(
      'flowctl: internal error: Error: boom\\u{001B}[2J\n',
    );
    out.length = 0;
    expect(reportError('x'.repeat(5000))).toBe(2);
    expect(out.join('').length).toBeLessThan(400);
    out.length = 0;
    expect(reportError({ secret: 1 })).toBe(2);
    expect(out.join('')).toBe(
      'flowctl: internal error: a thrown object value\n',
    );
  });

  it.each(['\u2800', '\ufffc', 'a\u20e3', 'e\u0301\u0302\u0303'])(
    'escapes hidden %j in strict mode only (C3)',
    (c) => {
      expect(terminalSafeLines(`x${c}y`)).not.toContain(c);
    },
  );

  it('escapes variation selectors and unassigned code points', () => {
    expect(terminalSafeLines('a\ufe0fb\u{e0100}c')).toBe(
      'a\\u{FE0F}b\\u{E0100}c',
    );
  });
});
