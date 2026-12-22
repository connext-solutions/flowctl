import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/main.js';
import { isWellKnownSecretName, tapflowScreen } from '../src/trust-tapflow.js';
import { confirmNonce, type Tty } from '../src/trust-tty.js';

describe('trust prompts are escape-safe (ADR 0025 section 3)', () => {
  it('shows the confirmed text with controls escaped and on one line', () => {
    const asked: string[] = [];
    const tty: Tty = {
      write: () => undefined,
      ask: (p) => {
        asked.push(p);
        return 'x';
      },
      close: () => undefined,
    };
    expect(() =>
      confirmNonce(tty, 'allow x\u001b[31m\u0007\u202e\nforged in a'),
    ).toThrow('did not match');
    const prompt = asked.join('');
    for (const bad of ['\u001b', '\u0007', '\u202e', '\n'])
      expect(prompt).not.toContain(bad);
    expect(prompt).toContain('\\u{001B}');
  });
});

describe('the Tapflow consent screen', () => {
  const grant = { envName: 'local', origin: 'http://h:1', tokenEnv: 'T' };
  const add = {
    envName: 'local',
    origin: 'http://h:1',
    tokenEnv: 'TAPFLOW_TOKEN',
  };

  it('names the token variable and escapes what it prints', () => {
    const screen = tapflowScreen(
      undefined,
      { grants: [{ ...grant, envName: 'a\u001b[0m' }] },
      add,
    );
    expect(screen).toContain(
      'NEW GRANT: env local, relay http://h:1, token variable TAPFLOW_TOKEN',
    );
    expect(screen).not.toContain('\u001b');
    expect(screen).not.toContain('WARNING');
  });

  it.each([
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'GITHUB_TOKEN',
    'NPM_TOKEN',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'MY_SECRET_ACCESS_KEY',
  ])('warns loudly for %s', (tokenEnv) => {
    expect(isWellKnownSecretName(tokenEnv)).toBe(true);
    expect(
      tapflowScreen(undefined, { grants: [grant] }, { ...add, tokenEnv }),
    ).toContain(`WARNING: ${tokenEnv} usually holds`);
  });

  it('does not warn for an ordinary token name', () => {
    expect(isWellKnownSecretName('TAPFLOW_TOKEN')).toBe(false);
  });
});

describe('config errors are escape-safe', () => {
  let err: string[];
  beforeEach(() => {
    err = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
      err.push(String(c));
      return true;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('prints an invalid config key without raw control characters', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flowctl-cfg-'));
    const file = join(dir, 'flowctl.config.yaml');
    writeFileSync(
      file,
      'defaultEnv: local\n"bad\\e[31mkey": 1\n'.replace('\\e', '\\u001b'),
    );
    expect(
      await runCli(['replay', '--config', file], {
        openStore: () => undefined,
      }),
    ).toBe(2);
    expect(err.join('')).not.toContain('\u001b');
    expect(err.join('')).toContain('\\u{001B}');
  });
});
