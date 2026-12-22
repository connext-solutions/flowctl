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
      'a\\u{001B}\nb\\u{202E}c',
    );
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(reportError(new ConfigError('one\ntwo'))).toBe(2);
  });

  it('returns undefined for an error it does not know', () => {
    expect(reportError(new Error('boom'))).toBeUndefined();
  });

  it('escapes variation selectors and unassigned code points', () => {
    expect(terminalSafeLines('a\ufe0fb\u{e0100}c')).toBe(
      'a\\u{FE0F}b\\u{E0100}c',
    );
  });
});
