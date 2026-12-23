import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFlows } from '@flowctl/tapflow';
import { STOP_SIGNALS, stopOnSignals } from '../src/mobile-signals.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fakeTapflow,
  junit,
  mobileProject,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-sig-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const SIGNALS = [
  'SIGINT',
  'SIGTERM',
  'SIGHUP',
  'SIGQUIT',
  'SIGUSR2',
  'SIGALRM',
  'SIGVTALRM',
  'SIGPROF',
] as const;
const counts = (): number[] => SIGNALS.map((s) => process.listenerCount(s));
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await sleep(25);
  expect(ok()).toBe(true);
}

describe('registering the stop signals', () => {
  it('skips a signal that cannot be listened to, never throws, and removes only what it added', () => {
    const real = process.on.bind(process);
    const spy = vi.spyOn(process, 'on').mockImplementation(((
      event: string,
      listener: (...a: unknown[]) => void,
    ) => {
      if (event === 'SIGALRM') throw new Error('unsupported signal');
      return real(event, listener);
    }) as typeof process.on);
    const before = SIGNALS.map((s) => process.listenerCount(s));
    let stop: ReturnType<typeof stopOnSignals> | undefined;
    expect(() => {
      stop = stopOnSignals();
    }).not.toThrow();
    spy.mockRestore();
    const during = SIGNALS.map((s) => process.listenerCount(s));
    expect(during[SIGNALS.indexOf('SIGALRM')]).toBe(
      before[SIGNALS.indexOf('SIGALRM')],
    );
    expect(during[SIGNALS.indexOf('SIGHUP')]).toBe(
      (before[SIGNALS.indexOf('SIGHUP')] ?? 0) + 1,
    );
    stop?.dispose();
    expect(SIGNALS.map((s) => process.listenerCount(s))).toEqual(before);
  });
});

describe('mobile run signal handling', () => {
  it('listens to exactly the eight stop signals', () => {
    expect([...STOP_SIGNALS]).toEqual([...SIGNALS]);
  });

  it.each(SIGNALS)(
    '%s stops the run: cancelled, exit 2, cleaned up',
    async (signal) => {
      const before = counts();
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
      expect(counts().every((n, i) => n === (before[i] ?? 0) + 1)).toBe(true);
      process.emit(signal);
      const r = await pending;
      expect(r.code).toBe(2);
      expect(r.out).toContain('mobile run: cancelled');
      expect(readdirSync(tmp)).toEqual([]);
      expect(counts()).toEqual(before);
    },
  );

  it('ignores a second signal and says it is stopping only once', async () => {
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
    process.emit('SIGINT');
    process.emit('SIGINT');
    process.emit('SIGHUP');
    const r = await pending;
    expect(r.code).toBe(2);
    expect(r.err.match(/stopping, waiting up to 7s/g)).toHaveLength(1);
    expect(r.err.match(/further signals are ignored/g)).toHaveLength(1);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('cancels an upload that never answers, within about a second, and spawns nothing', async () => {
    await relay.close();
    relay = await startRelay({ status: 201, body: '{}', hang: true });
    const fake = fakeTapflow({ junit: junit([['login'], ['pay']]) });
    const before = counts();
    const started = Date.now();
    const pending = run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload'],
      {
        tapflowBin: fake.bin,
        tmpdir: tmp,
      },
    );
    await until(() => relay.hits.count === 1);
    process.emit('SIGINT');
    const r = await pending;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.code).toBe(2);
    expect(r.out).toContain('cancelled (stopped during the upload)');
    expect(r.err).toContain('stopping the upload');
    expect(r.err).not.toContain('waiting up to');
    expect(r.err).toContain(
      'upload was cancelled; a build may exist on the relay',
    );
    expect(existsSync(join(fake.dir, 'record.json'))).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
    await until(() => relay.hits.closed === 1);
    expect(counts()).toEqual(before);
  });

  it('reports a signal that arrives after the run settled, after cleaning up', async () => {
    const fake = fakeTapflow({ junit: junit([['login'], ['pay']]) });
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
    expect(r.code).toBe(2);
    expect(r.out).toContain('result overridden: stop signal received; exit 2');
    expect(readdirSync(tmp)).toEqual([]);
  });
});

describe('an uploaded build is not lost', () => {
  it('names the rerun command when tapflow cannot be started after the upload', async () => {
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload'],
      {
        tapflowBin: join(tmp, 'no-such-tapflow'),
        tmpdir: tmp,
      },
    );
    expect(r.code).toBe(2);
    expect(r.err).toContain(
      'build 4711 was uploaded; rerun with: flowctl mobile run --build 4711',
    );
  });

  it('names it when the report directory cannot be made', async () => {
    const fake = fakeTapflow({ junit: junit([['login'], ['pay']]) });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload'],
      {
        tapflowBin: fake.bin,
        tmpdir: join(tmp, 'missing'),
      },
    );
    expect(r.code).toBe(2);
    expect(r.err).toContain('flowctl mobile run --build 4711');
  });

  it('says nothing about a build when the upload itself failed', async () => {
    await relay.close();
    relay = await startRelay({ status: 401, body: '{"error":"no"}' });
    const fake = fakeTapflow({ junit: junit([['login'], ['pay']]) });
    const r = await run(
      mobileProject(relay.url),
      ['mobile', 'run', '--upload'],
      {
        tapflowBin: fake.bin,
        tmpdir: tmp,
      },
    );
    expect(r.code).toBe(2);
    expect(r.err).not.toContain('was uploaded');
    expect(existsSync(join(fake.dir, 'record.json'))).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
  });
});
