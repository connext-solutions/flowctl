import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import {
  loadConfig,
  planExport,
  TrustError,
  type TrustStore,
} from '@flowctl/core';
import { testOwnerKey, testStore } from '@flowctl/core-testing';
import { runCli } from '../src/main.js';
import {
  confirmAndExport,
  exportScreen,
  reportLines,
  SIGNED_PHRASE,
} from '../src/trust-ci.js';
import type { Tty } from '../src/trust-tty.js';
import { USAGE } from '../src/usage.js';

let err: string[];
let out: string[];
let file: string;
let root: string;
let store: TrustStore;
beforeEach(() => {
  err = [];
  out = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
    err.push(String(c));
    return true;
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((c) => {
    out.push(String(c));
    return true;
  });
  root = realpathSync(mkdtempSync(join(tmpdir(), 'flowctl-cli-ci-')));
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
  runCli([...argv, '--config', file], {
    openStore: () => store,
    skipTtyCheck: true,
  });
const bundleDir = (): string =>
  join(mkdtempSync(join(tmpdir(), 'flowctl-cli-bundle-')), 'bundle');
const request = (dir: string) => ({
  dir,
  layout: 'signed',
  runnerRoots: [`${root}=/runner/work`],
});

/** A terminal that answers the phrase, then the nonce it was shown, then the passphrase; it records what it showed. */
function tty(phrase: string): Tty & { shown: string[] } {
  const shown: string[] = [];
  return {
    shown,
    write: (t) => void shown.push(t),
    ask(prompt) {
      shown.push(prompt);
      if (prompt.includes('type:')) return phrase;
      const nonce = /type ([0-9a-f]{6}): $/.exec(prompt)?.[1];
      return nonce ?? 'pass-phrase-1234';
    },
    close: () => undefined,
  };
}

describe('flowctl trust export --for-ci without a terminal', () => {
  it('is a usage error (exit 2) for a missing or unbuilt layout and a bad --expires', async () => {
    const dir = bundleDir();
    for (const more of [
      [],
      ['--layout', 'uid'],
      ['--layout', 'signed', '--expires', '91'],
    ]) {
      err.length = 0;
      expect(
        await run([
          'trust',
          'export',
          '--for-ci',
          dir,
          '--runner-root',
          `${root}=/runner/work`,
          ...more,
        ]),
      ).toBe(2);
    }
    expect(existsSync(dir)).toBe(false);
  });

  it('ends tty_required (exit 3) and writes nothing', async () => {
    const dir = bundleDir();
    expect(
      await run([
        'trust',
        'export',
        '--for-ci',
        dir,
        '--layout',
        'signed',
        '--runner-root',
        `${root}=/runner/work`,
      ]),
    ).toBe(3);
    expect(err.join('')).toContain('tty_required');
    expect(existsSync(dir)).toBe(false);
  });

  it('refuses without --for-ci and without a store', async () => {
    expect(await run(['trust', 'export', bundleDir()])).toBe(2);
    expect(err.join('')).toContain('--for-ci');
    err.length = 0;
    expect(
      await runCli(
        [
          'trust',
          'export',
          '--for-ci',
          bundleDir(),
          '--layout',
          'signed',
          '--config',
          file,
        ],
        {
          openStore: () => undefined,
          skipTtyCheck: true,
        },
      ),
    ).toBe(3);
    expect(err.join('')).toContain('trust_missing');
  });
});

describe('the typed phrase of trust export --for-ci', () => {
  it('shows what signed protects and what it does not, and writes nothing on a wrong phrase', () => {
    const dir = bundleDir();
    const t = tty('yes');
    const plan = planExport(store, request(dir));
    expect(() => confirmAndExport(t, store, plan, testOwnerKey)).toThrow(
      TrustError,
    );
    const screen = t.shown.join('');
    expect(screen).toContain('PROTECTS');
    expect(screen).toContain('does NOT protect');
    expect(screen).toContain(SIGNED_PHRASE);
    expect(existsSync(dir)).toBe(false);
    expect(store.data.exportSeq).toBeUndefined();
  });

  it('exports after the phrase and the nonce, and prints no passphrase', () => {
    const dir = bundleDir();
    const t = tty(SIGNED_PHRASE);
    const plan = planExport(store, request(dir));
    const report = confirmAndExport(t, store, plan, testOwnerKey);
    expect(existsSync(join(dir, 'bundle.json'))).toBe(true);
    const text = [...reportLines(report), ...exportScreen(plan)].join('\n');
    expect(text).toContain(`ownerFingerprint=${testOwnerKey().fingerprint}`);
    expect(text).toContain('0 system1, 0 tapflow');
    expect(text).not.toContain('pass-phrase-1234');
  });
});

describe('flowctl trust verify-bundle', () => {
  it('is a usage error without the pinned fingerprint and layout', async () => {
    expect(await run(['trust', 'verify-bundle', bundleDir()])).toBe(2);
    expect(err.join('')).toContain('ci_pin_invalid');
  });

  it('refuses a directory that is no bundle, and reads no config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flowctl-cli-empty-'));
    const code = await runCli(
      [
        'trust',
        'verify-bundle',
        dir,
        '--owner-fingerprint',
        'a'.repeat(64),
        '--expect-layout',
        'signed',
        '--config',
        join(dir, 'missing.yaml'),
      ],
      { openStore: () => undefined },
    );
    expect(code).toBe(3);
    expect(err.join('')).toContain('bundle_unsigned');
  });

  it('is listed in the usage text with --ci-pin and the export', () => {
    for (const word of ['trust export', 'trust verify-bundle', '--ci-pin'])
      expect(USAGE).toContain(word);
  });
});

describe('--ci-pin', () => {
  it('is refused with a store that has no ci section', async () => {
    expect(await run(['observe', '--ci-pin', `${'a'.repeat(64)}:signed`])).toBe(
      3,
    );
    expect(err.join('')).toContain('ci_pin_mismatch');
  });

  it('is a usage error when malformed', async () => {
    expect(await run(['observe', '--ci-pin', 'nope'])).toBe(2);
    expect(err.join('')).toContain('ci_pin_invalid');
  });
});
