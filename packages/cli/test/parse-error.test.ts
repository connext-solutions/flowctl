import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/main.js';

let err: string[];
beforeEach(() => {
  err = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
    err.push(String(c));
    return true;
  });
});
afterEach(() => vi.restoreAllMocks());

const TOKEN_LIKE = '--tflw_pat_Zk3Qp9Wm7Xc2Vb5N8abcdef0123456789';

describe('an argument parse error is safe to print', () => {
  it.each([
    ['mobile', 'upload', '--bogus\u001b[2J'],
    ['replay', '--x\u202e\u0007evil'],
    ['mobile', 'upload', TOKEN_LIKE],
    ['mobile', 'run', `${TOKEN_LIKE}=1`],
  ])('%j exits 2 with usage and no raw control character', async (...argv) => {
    const code = await runCli(argv, { openStore: () => undefined });
    expect(code).toBe(2);
    expect(err.join('')).toContain('Usage:');
    for (const c of ['\u001b', '\u0007', '\u202e'])
      expect(err.join('')).not.toContain(c);
  });

  it('shows only a short prefix of a long option name, in every place it appears', async () => {
    await runCli(['mobile', 'upload', TOKEN_LIKE], {
      openStore: () => undefined,
    });
    const text = err.join('');
    expect(text).toContain("Unknown option '--tflw_pat_Zk3Qp…");
    expect(text).not.toContain('Zk3Qp9Wm');
    expect(text).not.toContain('0123456789');
  });

  it('escapes an escape sequence in the option name', async () => {
    await runCli(['mobile', 'upload', '--bogus\u001b[2J'], {
      openStore: () => undefined,
    });
    expect(err.join('')).toContain('\\u{001B}');
  });
});
