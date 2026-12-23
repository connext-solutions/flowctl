import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/main.js';
import {
  fakeTapflow,
  junit,
  mobileProject,
  type Relay,
  run,
  startRelay,
  TOKEN,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-safe-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** Every line that a CI log would read as a command, or a raw control character. */
const forged = (text: string): string[] =>
  text
    .split('\n')
    .filter(
      (l) => /^(::|##|---|\+\+\+|~~~|\^\^\^)/.test(l) || l.includes('\u001b'),
    );

const go = (mode: Parameters<typeof fakeTapflow>[0]) =>
  run(mobileProject(relay.url), ['mobile', 'run', '--build', '9'], {
    tapflowBin: fakeTapflow(mode).bin,
    tmpdir: tmp,
  });

describe('mobile run output is safe to print', () => {
  it('neutralises hostile flow messages from the report', async () => {
    const r = await go({
      exit: 1,
      junit: junit([
        ['login'],
        ['pay', '&#27;[31mred&#10;::error::forged&#10;## also'],
      ]),
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL pay');
    expect(forged(r.out + r.err)).toEqual([]);
  });

  it('neutralises hostile output of the child on a failed run', async () => {
    const r = await go({
      exit: 1,
      junit: junit([['login'], ['pay', 'no']]),
      stdout:
        'zw\u200dj\n\u001b[31mred\u001b[0m\n::error::from stdout\n##[group]x\n',
      stderr: '\u202eevil\n::warning::from stderr\r\n---\n',
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('stdout (last');
    expect(r.out).toContain('from stdout');
    expect(forged(r.out + r.err)).toEqual([]);
    expect(r.out).not.toContain('\u202e');
  });

  it('escapes hidden characters the package keeps in a flow name', async () => {
    const r = await go({
      exit: 1,
      junit: junit([['a&#8205;b', 'no'], ['pay']]),
    });
    expect(r.out).toContain('a\\u{200D}b');
    expect(r.out).not.toContain('\u200d');
  });

  it('refuses a report with a hostile flow name without printing it raw', async () => {
    const r = await go({
      exit: 0,
      junit: '<testsuite><testcase name="a&#27;[2Jb"/></testsuite>',
    });
    expect(r.code).toBe(2);
    expect(r.out).toContain('mobile run: error');
    expect(forged(r.out + r.err)).toEqual([]);
  });

  it('never prints the token the child, the report or the relay echoes', async () => {
    const r = await go({
      exit: 1,
      junit: junit([['login'], ['pay', `denied for ${TOKEN}`]]),
      stdout: 'using $TOKEN now\n',
      stderr: `auth ${TOKEN}\n`,
    });
    expect(r.code).toBe(1);
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(r.out).toContain('using');
    expect(r.out + r.err).not.toContain(TOKEN.slice(0, 12));
  });

  it('writes nothing into the project and removes SIGINT handlers it added', async () => {
    const p = mobileProject(relay.url);
    const before = readdirSync(p.root).sort();
    const listeners = process.listenerCount('SIGINT');
    const fake = fakeTapflow({ junit: junit([['login'], ['pay']]) });
    const r = await run(p, ['mobile', 'run', '--build', '9'], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
    });
    expect(r.code).toBe(0);
    expect(readdirSync(p.root).sort()).toEqual(before);
    expect(process.listenerCount('SIGINT')).toBe(listeners);
    expect(process.listenerCount('SIGTERM')).toBe(listeners);
  });
});

describe('mobile commands are usage-checked before the trust store is read', () => {
  const err: string[] = [];
  beforeEach(() => {
    err.length = 0;
    vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
      err.push(String(c));
      return true;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['mobile'],
    ['mobile', 'frobnicate'],
    ['mobile', 'upload', 'extra'],
    ['mobile', 'run', '--upload', '--build', 'b'],
    ['mobile', 'run'],
    ['mobile', 'run', '--build', 'b', '--timeout', 'soon'],
  ])('%j exits 2 without opening the store', async (...argv) => {
    const openStore = vi.fn(() => undefined);
    expect(await runCli(argv, { openStore })).toBe(2);
    expect(openStore).not.toHaveBeenCalled();
  });
});
