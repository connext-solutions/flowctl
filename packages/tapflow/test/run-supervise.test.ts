import { describe, expect, it, vi } from 'vitest';
import { FakeChild, start } from './fake-child.js';

const PID = 999_999_999;
const withPid = (): FakeChild =>
  Object.assign(new FakeChild(), { pid: PID as unknown as undefined });
const sleep = (ms: number): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe('runFlows lifecycle: exit, pipes and late errors', () => {
  it('settles with the real exit code when a grandchild holds the pipes after the exit', async () => {
    const run = start({ killGraceMs: 40 });
    await run.spawned;
    run.child.emit('exit', 0, null);
    expect(await run.result).toMatchObject({
      outcome: 'passed',
      exitCode: 0,
      timedOut: false,
    });
  });

  it('a timeout after the exit settles at once and keeps the exit code', async () => {
    const run = start({ timeoutMs: 30, killGraceMs: 5000 });
    await run.spawned;
    run.child.emit('exit', 0, null);
    const started = Date.now();
    expect(await run.result).toMatchObject({
      outcome: 'passed',
      timedOut: false,
      exitCode: 0,
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('an abort after the exit settles at once and stays passed', async () => {
    const controller = new AbortController();
    const run = start({ signal: controller.signal, killGraceMs: 5000 });
    await run.spawned;
    run.child.emit('exit', 0, null);
    controller.abort();
    expect(await run.result).toMatchObject({
      outcome: 'passed',
      aborted: false,
    });
  });

  it('a late error with a pid settles as an error after the grace if no close follows', async () => {
    const run = start({ killGraceMs: 40 }, withPid());
    await run.spawned;
    run.child.emit('error', new Error('EPIPE'));
    const result = await run.result;
    expect(result.outcome).toBe('error');
    expect(result.hint).toMatch(/did not close: EPIPE/);
  });

  it.each([0, 1, -5, 1.5, process.pid])(
    'never signals a group for pid %s',
    async (pid) => {
      const calls: unknown[] = [];
      const spy = vi.spyOn(process, 'kill').mockImplementation((...args) => {
        calls.push(args);
        return true;
      });
      try {
        const child = Object.assign(new FakeChild(), {
          pid: pid as unknown as undefined,
        });
        child.dies = undefined;
        const run = start({ timeoutMs: 20, killGraceMs: 40 }, child);
        await run.spawned;
        await sleep(80);
        child.end(null, 'SIGTERM');
        await run.result;
      } finally {
        spy.mockRestore();
      }
      expect(calls).toEqual([]);
    },
  );

  it('signals the negated group for a real-looking pid, first SIGTERM and last SIGKILL', async () => {
    const calls: unknown[][] = [];
    const spy = vi.spyOn(process, 'kill').mockImplementation((...args) => {
      calls.push(args);
      return true;
    });
    try {
      const child = withPid();
      const run = start({ timeoutMs: 20, killGraceMs: 40 }, child);
      await run.spawned;
      await sleep(30);
      child.end(null, 'SIGTERM');
      await run.result;
    } finally {
      spy.mockRestore();
    }
    expect(calls[0]).toEqual([-PID, 'SIGTERM']);
    expect(calls.at(-1)).toEqual([-PID, 'SIGKILL']);
  });
});
