import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '@flowctl/core';
import { testStore } from '@flowctl/core-testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/main.js';
import { terminalSafe } from '../src/summary.js';

describe('terminalSafe keeps blocking ASCII smuggling (B1)', () => {
  it.each([
    ['a tag character', 'x\u{e0041}y'],
    ['a variation selector supplement', 'x\u{e0100}y'],
    ['a hangul filler', 'x\u3164y'],
    ['a halfwidth filler', 'x\uffa0y'],
    ['a choseong filler', 'x\u115fy'],
    ['a braille blank', 'x\u2800y'],
    ['an object replacement', 'x\ufffcy'],
    ['a grapheme joiner', 'x\u034fy'],
  ])('escapes %s', (_n, text) => {
    expect(terminalSafe(text)).toContain('\\u{');
    expect(terminalSafe(text)).not.toBe(text);
  });

  it.each([
    'x\u0600y',
    'x\u06ddy',
    'x\u070fy',
    'x\u17b4y',
    'x\u180by',
    'x\ufff9y',
    'x\u{1d173}y',
    'x\u{110bd}y',
  ])('escapes the format character in %j', (t) => {
    expect(terminalSafe(t)).toContain('\\u{');
  });

  it('keeps a ZWJ escaped and passes Vietnamese in NFC and NFD', () => {
    expect(terminalSafe('a\u200db')).toContain('\\u{200D}');
    const vi = 'Nguyễn Văn Ạ, Đặng';
    expect(terminalSafe(vi.normalize('NFC'))).toBe(vi.normalize('NFC'));
    expect(terminalSafe(vi.normalize('NFD'))).toBe(vi.normalize('NFD'));
  });

  it('leaves emoji, no-break spaces and Vietnamese text unchanged', () => {
    for (const t of [
      'family ❤\ufe0f ok',
      'a\u00a0b',
      'Đăng nhập thành công, Nguyễn Văn Ạ',
    ])
      expect(terminalSafe(t)).toBe(t);
  });
});

describe('a bad argument is reported only after a terminal is there (L3)', () => {
  let err: string[];
  let store: ReturnType<typeof testStore>;
  let file: string;
  beforeEach(() => {
    err = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
      err.push(String(c));
      return true;
    });
    const dir = mkdtempSync(join(tmpdir(), 'flowctl-r6cli-'));
    mkdirSync(join(dir, '.flows'));
    file = join(dir, 'flowctl.config.yaml');
    writeFileSync(
      file,
      'defaultEnv: local\nenvs:\n  local: { baseUrl: "http://127.0.0.1:9" }\nprofiles:\n  manager: {}\n',
    );
    store = testStore(loadConfig(file));
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [['system1', 'api.typesafe.ai', 'KEY', 'local'], 'is not host:port'],
    [
      ['origin', 'local', 'nowhere', 'https://api.example.com'],
      'is not visit or call',
    ],
    [['language', 'Vietnamese'], 'not a language code'],
    [['locale', 'vi_VN'], 'not a locale'],
    [['production-origin', 'https://erp.example.com/x'], 'not an origin'],
  ])(
    'trust add %j: seam shows the rule, piped shows tty_required',
    async (args, says) => {
      const argv = ['trust', 'add', ...args, '--config', file];
      expect(
        await runCli(argv, { openStore: () => store, skipTtyCheck: true }),
      ).toBe(3);
      expect(err.join('')).toContain(says);
      err.length = 0;
      expect(await runCli(argv, { openStore: () => store })).toBe(3);
      expect(err.join('')).toContain('tty_required');
      expect(err.join('')).not.toContain(says);
    },
  );

  it('revokes without reading a broken repo config', async () => {
    writeFileSync(file, 'envs: [this is: not valid');
    const code = await runCli(
      [
        'trust',
        'revoke',
        'tapflow',
        'local',
        'http://192.168.1.20:4000',
        '--config',
        file,
      ],
      { openStore: () => store, skipTtyCheck: true },
    );
    expect(code).toBe(3);
    expect(err.join('')).toContain('tty_required');
    expect(err.join('')).not.toContain('Invalid');
  });

  it('keeps a bad export option a usage error and trust revoke tapflow piped tty_required', async () => {
    const run = (a: string[]) =>
      runCli([...a, '--config', file], { openStore: () => store });
    expect(
      await run(['trust', 'export', '--for-ci', '/tmp/x', '--layout', 'uid']),
    ).toBe(2);
    expect(
      await run([
        'trust',
        'revoke',
        'tapflow',
        'local',
        'http://192.168.1.20:4000',
      ]),
    ).toBe(3);
    expect(err.join('')).toContain('tty_required');
  });
});
