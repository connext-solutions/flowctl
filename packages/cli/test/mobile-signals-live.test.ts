import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeTapflow,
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
    expect(
      [process.stderr, process.stdout].map((x) => x.listenerCount('error')),
    ).toEqual(before);
  });
});
