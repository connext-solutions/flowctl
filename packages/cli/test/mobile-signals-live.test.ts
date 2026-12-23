import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFlows } from '@flowctl/tapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeTapflow,
  junit,
  mobileProject,
  recordOf,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-live-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await sleep(25);
  expect(ok()).toBe(true);
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('mobile run when the terminal is gone', () => {
  it.each(['SIGHUP', 'SIGQUIT'] as const)(
    '%s with stdout and stderr that throw still kills a TERM-ignoring tapflow, removes the report directory and exits 2',
    async (signal) => {
      const fake = fakeTapflow({ hang: true, ignoreTerm: true });
      const pending = run(
        mobileProject(relay.url),
        ['mobile', 'run', '--build', '9'],
        {
          tapflowBin: fake.bin,
          tmpdir: tmp,
        },
      );
      await until(() => existsSync(join(fake.dir, 'record.json')));
      const pid = recordOf(fake.dir).pid;
      expect(alive(pid)).toBe(true);
      const broken = (): boolean => {
        throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      };
      vi.spyOn(process.stderr, 'write').mockImplementation(broken);
      vi.spyOn(process.stdout, 'write').mockImplementation(broken);
      process.emit(signal);
      const r = await pending;
      expect(r.code).toBe(2);
      expect(readdirSync(tmp)).toEqual([]);
      expect(alive(pid)).toBe(false);
    },
    30_000,
  );

  it('an error event on stderr or stdout during the run does not end the process, and the listeners go away after', async () => {
    const before = [process.stderr, process.stdout].map((x) =>
      x.listenerCount('error'),
    );
    const fake = fakeTapflow({ hang: true });
    const pending = run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      {
        tapflowBin: fake.bin,
        tmpdir: tmp,
      },
    );
    await until(() => existsSync(join(fake.dir, 'record.json')));
    expect(() => {
      process.stderr.emit('error', new Error('EPIPE'));
      process.stdout.emit('error', new Error('EPIPE'));
    }).not.toThrow();
    process.emit('SIGINT');
    expect((await pending).code).toBe(2);
    expect(process.stderr.listenerCount('error')).toBeGreaterThan(0);
    expect(process.stdout.listenerCount('error')).toBeGreaterThan(0);
    expect(() => {
      process.stderr.emit('error', new Error('late EPIPE'));
      process.stdout.emit('error', new Error('late EPIPE'));
    }).not.toThrow();
    await new Promise((ok) => setImmediate(ok));
    await new Promise((ok) => setImmediate(ok));
    [process.stderr, process.stdout].forEach((x, i) =>
      expect(x.listenerCount('error')).toBeLessThanOrEqual(before[i] ?? 0),
    );
  });

  it('puts the result-overridden notice on stderr when stdout is closed', async () => {
    const fake = fakeTapflow({ junit: junit([['login'], ['pay']]) });
    const closed = vi
      .spyOn(process.stdout, 'destroyed', 'get')
      .mockReturnValue(true);
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9'],
      {
        tapflowBin: fake.bin,
        tmpdir: tmp,
        seams: {
          runFlows: async (o) => {
            const done = await runFlows(o);
            process.emit('SIGTERM');
            return done;
          },
        },
      },
    );
    closed.mockRestore();
    expect(r.code).toBe(2);
    expect(r.err).toContain('result overridden: stop signal received; exit 2');
    expect(r.out).not.toContain('result overridden');
  });
});
