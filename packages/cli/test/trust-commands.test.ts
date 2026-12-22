import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { loadConfig, type TrustStore } from '@flowctl/core';
import { testStore } from '@flowctl/core-testing';
import { runCli } from '../src/main.js';

/**
 * Trust commands that refuse before any prompt or have no terminal to prompt on (ADR 0025 section 3). They start no
 * browser, so they run in the unit tier.
 */
let err: string[];
let file: string;
let store: TrustStore;
beforeEach(() => {
  err = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
    err.push(String(c));
    return true;
  });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const root = mkdtempSync(join(tmpdir(), 'flowctl-cli-trust-'));
  mkdirSync(join(root, '.flows'));
  file = join(root, 'flowctl.config.yaml');
  writeFileSync(
    file,
    stringify({
      defaultEnv: 'local',
      envs: { local: { baseUrl: 'http://127.0.0.1:9' } },
      profiles: { manager: {} },
    }),
  );
  store = testStore(loadConfig(file));
});
afterEach(() => vi.restoreAllMocks());

const run = (argv: string[]): Promise<number> =>
  runCli([...argv, '--config', file], { openStore: () => store });
const runSeam = (argv: string[]): Promise<number> =>
  runCli([...argv, '--config', file], {
    openStore: () => store,
    skipTtyCheck: true,
  });

describe('flowctl trust commands without a terminal', () => {
  it.each([
    [['api.typesafe.ai', 'TYPESAFE_API_KEY', 'local'], 3, 'is not host:port'],
    [['api.typesafe.ai:443', 'TYPESAFE_API_KEY'], 2, 'Usage'],
    [['api.typesafe.ai:443', 'TYPESAFE_API_KEY', 'local'], 3, 'tty_required'],
  ])(
    'trust add system1 %j exits %d with %s (T1.1)',
    async (args, code, says) => {
      expect(await runSeam(['trust', 'add', 'system1', ...args])).toBe(code);
      expect(err.join('')).toContain(says);
    },
  );

  it.each([
    [['local', 'http://h:4000?x=1', 'TAPFLOW_TOKEN'], 3, 'tty_required'],
    [['local', 'http://127.0.0.1:4000'], 2, 'Usage'],
    [['local', 'http://127.0.0.1:4000', 'TAPFLOW_TOKEN'], 3, 'tty_required'],
  ])(
    'trust add tapflow %j exits %d with %s (ADR 0051)',
    async (args, code, says) => {
      expect(await runSeam(['trust', 'add', 'tapflow', ...args])).toBe(code);
      expect(err.join('')).toContain(says);
    },
  );

  it.each([
    ['default-env', 'nope'],
    ['tapflow', 'local', 'http://h:1/x', 'TAPFLOW_TOKEN'],
    ['profile', 'nobody', 'QA_PASSWORD', 'secret'],
  ])(
    'piped: trust add %j asks for a terminal before any validation',
    async (...args) => {
      expect(await run(['trust', 'add', ...args])).toBe(3);
      expect(err.join('')).toContain('tty_required');
      expect(err.join('')).not.toContain('is not classed');
    },
  );

  it('keeps a usage error a usage error (exit 2) even without a terminal (D1)', async () => {
    expect(
      await run([
        'trust',
        'add',
        'destructive',
        'leave-submit',
        '--env',
        'local',
      ]),
    ).toBe(2);
    expect(err.join('')).not.toContain('tty_required');
    err.length = 0;
    expect(
      await run([
        'trust',
        'add',
        'destructive',
        'x',
        '--renew',
        '--renew-env',
        'local',
      ]),
    ).toBe(2);
    expect(await run(['trust', 'key', 'new', '--person', 'Alice'])).toBe(2);
    expect(await run(['trust', 'export', '/tmp/x'])).toBe(2);
  });

  it('asks for a terminal first, whatever the config path, for every interactive command', async () => {
    const out = await runCli(
      [
        'trust',
        'add',
        'env',
        'x',
        '--config',
        '/nonexistent/flowctl.config.yaml',
      ],
      { openStore: () => store },
    );
    expect(out).toBe(3);
    expect(err.join('')).toContain('tty_required');
    expect(err.join('')).not.toContain('No flowctl.config.yaml');
  });

  it('asks for a terminal before it reads a tampered or missing store', async () => {
    store = undefined as never;
    expect(await run(['trust', 'add', 'default-env', 'x\u001b[31m'])).toBe(3);
    const text = err.join('');
    expect(text).toContain('tty_required');
    expect(text).not.toContain('\u001b');
    expect(text.trim().split('\n')).toHaveLength(1);
  });

  it.each([
    [['local', 'nowhere', 'https://api.example.com'], 'is not visit or call'],
    [['local', 'call', 'https://api.example.com/v1'], 'is not an origin'],
    [['local', 'call', 'https://api.example.com'], 'tty_required'],
  ])('trust add origin %j exits 3 with %s (T1.2)', async (args, says) => {
    expect(await runSeam(['trust', 'add', 'origin', ...args])).toBe(3);
    expect(err.join('')).toContain(says);
  });

  it.each([
    [['trust', 'key', 'rotate-owner']],
    [['trust', 'init', '--replace']],
  ])('%j exits 3 with tty_required (T1.0)', async (argv) => {
    expect(await run(argv)).toBe(3);
    expect(err.join('')).toContain('tty_required');
  });
});
