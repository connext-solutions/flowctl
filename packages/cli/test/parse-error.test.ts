import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPTIONS, traceMode } from '../src/argv.js';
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
const known = Object.keys(OPTIONS);
const cli = async (argv: string[]): Promise<{ code: number; text: string }> => {
  const code = await runCli(argv, { openStore: () => undefined });
  return { code, text: err.join('') };
};

describe('an argument parse error is safe to print', () => {
  it.each([
    ['mobile', 'upload', '--bogus\u001b[2J'],
    ['replay', '--x\u202e\u0007evil'],
    ['mobile', 'upload', `--${SECRET}`],
    ['mobile', 'run', `--${SECRET}=1`],
  ])('%j exits 2 with usage and no raw control character', async (...argv) => {
    const { code, text } = await cli(argv);
    expect(code).toBe(2);
    expect(text).toContain('Usage:');
    for (const c of ['\u001b', '\u0007', '\u202e'])
      expect(text).not.toContain(c);
  });

  it.each([
    `--$&${SECRET}`,
    `--$'${SECRET}`,
    `--$\`${SECRET}`,
    `--${SECRET}`,
    `--${SECRET.slice(0, 12)}`,
    `--${SECRET}=value`,
  ])('never echoes any part of the unknown option %s', async (option) => {
    const { text } = await cli(['mobile', 'upload', option]);
    expect(text).toContain('Unknown option at argument 3');
    expect(text).not.toContain(SECRET.slice(0, 8));
    expect(text).not.toContain('$');
  });

  it('says where the unknown option is, counting arguments from 1', async () => {
    const { text } = await cli(['replay', '--config', 'x', '--zzzzzz']);
    expect(text).toContain('Unknown option at argument 4');
  });

  it.each([
    ['--bild', '--build'],
    ['--bui$&', '--build'],
    ['--no-recrod', '--no-record'],
    ['--artefacts', '--artifacts'],
  ])(
    'suggests the known option for %s without echoing the typed one',
    async (typed, wanted) => {
      const { text } = await cli(['mobile', 'run', typed]);
      expect(text).toContain(`Did you mean ${wanted}?`);
      expect(text).not.toContain(typed);
    },
  );

  it('suggests at distance 2', async () => {
    expect((await cli(['mobile', 'run', '--artifac'])).text).toContain(
      'Did you mean --artifacts?',
    );
  });

  it('suggests nothing at distance 3', async () => {
    expect((await cli(['mobile', 'run', '--artifa'])).text).not.toContain(
      'Did you mean',
    );
  });

  it('suggests nothing for a far or very long name', async () => {
    expect((await cli(['mobile', 'run', '--zzzzzz'])).text).not.toContain(
      'Did you mean',
    );
    expect(
      (await cli(['mobile', 'run', `--${'b'.repeat(41)}`])).text,
    ).not.toContain('Did you mean');
  });

  it('keeps the name of a known option when its value is missing', async () => {
    const { code, text } = await cli(['mobile', 'run', '--build']);
    expect(code).toBe(2);
    expect(text).toContain("Option '--build <value>' argument missing");
  });

  it('expands no replacement pattern and hides a quoted unknown name', () => {
    expect(parseErrorText("Option '--$&evil' x", ['build'])).toBe(
      "Option '(hidden)' x",
    );
    expect(parseErrorText("Unknown option '--bild'", known, ['--bild'])).toBe(
      'Unknown option at argument 1. Did you mean --build?',
    );
  });
});

describe('an unknown trust word and --trace are not echoed', () => {
  it.each([
    [['trust', SECRET]],
    [['trust', `x\u001b[2J${SECRET}`]],
    [['trust', 'add', SECRET]],
    [['trust', 'key', 'zzzz']],
  ])('%j', async (argv) => {
    const { code, text } = await cli(argv);
    expect(code).toBe(2);
    expect(text).toContain('(name hidden)');
    expect(text).not.toContain(SECRET.slice(0, 8));
    expect(text).not.toContain('zzzz');
    expect(text).not.toContain('\u001b');
  });

  it('shows a known trust word, and a hook hint that is a placeholder to fill in, not a command to paste', async () => {
    const { text } = await cli(['trust', 'link']);
    expect(text).toContain('"trust link" is not available yet');
    const hook = await cli(['trust', 'leave-approve']);
    expect(hook.text).toContain('flowctl trust hook <flow-name>');
    expect(hook.text).not.toContain('leave-approve');
  });

  it('--trace names the rule, never the value', () => {
    expect(() => traceMode(SECRET)).toThrow('--trace must be safe or full');
    expect(() => traceMode(SECRET)).not.toThrow(new RegExp(SECRET.slice(0, 8)));
  });
});
