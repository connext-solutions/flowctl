import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/main.js';
import { parseErrorText } from '../src/report-error.js';

let err: string[];
beforeEach(() => {
  err = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
    err.push(String(c));
    return true;
  });
});
afterEach(() => vi.restoreAllMocks());

const SECRET = 'tflw_pat_Zk3Qp9Wm7Xc2Vb5N8abcdef0123456789';
const TOKEN_LIKE = `--${SECRET}`;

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

  it.each([
    `--$&${SECRET}`,
    `--$'${SECRET}`,
    `--$\`${SECRET}`,
    `--${SECRET}`,
    `--${SECRET.slice(0, 12)}`,
    `--${SECRET}=value`,
  ])('never echoes any part of the unknown option %s', async (option) => {
    await runCli(['mobile', 'upload', option], { openStore: () => undefined });
    const text = err.join('');
    expect(text).toContain('Unknown option (name hidden)');
    expect(text).not.toContain(SECRET.slice(0, 8));
    expect(text).not.toContain('--$');
  });

  it('hides the escape sequence of an unknown option instead of echoing it', async () => {
    await runCli(['mobile', 'upload', '--bogus\u001b[2J'], {
      openStore: () => undefined,
    });
    expect(err.join('')).toContain('Unknown option (name hidden)');
    expect(err.join('')).not.toContain('bogus');
  });

  it('keeps the name of a known option when its value is missing', async () => {
    const code = await runCli(['mobile', 'run', '--build'], {
      openStore: () => undefined,
    });
    expect(code).toBe(2);
    expect(err.join('')).toContain("Option '--build <value>' argument missing");
  });

  it('expands no replacement pattern of its own', () => {
    expect(parseErrorText("Option '--$&evil' x", ['build'])).toBe(
      "Option '(hidden)' x",
    );
  });
});

describe('an unknown trust word is echoed short and escaped', () => {
  it.each([
    [['trust', SECRET]],
    [['trust', `x\u001b[2J${SECRET}`]],
    [['trust', 'add', SECRET]],
  ])('%j', async (argv) => {
    const code = await runCli(argv, { openStore: () => undefined });
    expect(code).toBe(2);
    const text = err.join('');
    expect(text).not.toContain(SECRET.slice(0, 20));
    expect(text).not.toContain('\u001b');
  });
});
