import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TapflowUploadError } from '../src/index.js';
import { openBuild } from '../src/build-file.js';
import { FakeChild, start } from './fake-child.js';

const PID = 999_999_998;
const withPid = (): FakeChild =>
  Object.assign(new FakeChild(), { pid: PID as unknown as undefined });
const sleep = (ms: number): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe('drainMs is independent of killGraceMs', () => {
  it('settles after drainMs, not after the long kill grace', async () => {
    const run = start({ killGraceMs: 60_000, drainMs: 40 });
    await run.spawned;
    run.child.emit('exit', 0, null);
    const started = Date.now();
    expect(await run.result).toMatchObject({ outcome: 'passed', exitCode: 0 });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('refuses a drainMs that is not a timer value', async () => {
    await expect(start({ drainMs: 0 }).result).rejects.toThrow(/drainMs/);
  });
});

describe('exit handling', () => {
  it('kills the group and destroys the pipes when exit comes without close', async () => {
    const calls: unknown[][] = [];
    const spy = vi.spyOn(process, 'kill').mockImplementation((...args) => {
      calls.push(args);
      return true;
    });
    try {
      const child = withPid();
      const run = start({ drainMs: 30 }, child);
      await run.spawned;
      child.emit('exit', 0, null);
      await run.result;
      expect(calls).toContainEqual([-PID, 'SIGKILL']);
      expect(child.stdout.destroyed).toBe(true);
      expect(child.stderr.destroyed).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not escalate to SIGKILL after the child has exited', async () => {
    const child = new FakeChild();
    child.dies = undefined;
    const run = start({ timeoutMs: 20, killGraceMs: 60, drainMs: 400 }, child);
    await run.spawned;
    await sleep(40);
    expect(child.kills).toEqual(['SIGTERM']);
    child.emit('exit', 143, null);
    await sleep(150);
    expect(child.kills).toEqual(['SIGTERM']);
    child.end(143);
    await run.result;
  });

  it('survives a second error and lets the real close win after a late error', async () => {
    const child = withPid();
    const spy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const run = start({ killGraceMs: 5000 }, child);
      await run.spawned;
      child.emit('error', new Error('EPIPE one'));
      child.emit('error', new Error('EPIPE two'));
      child.end(0);
      const result = await run.result;
      expect(result).toMatchObject({ outcome: 'passed', exitCode: 0 });
      expect(result.hint).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('settles a late error after the grace even when a second error follows', async () => {
    const child = withPid();
    const spy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const run = start({ killGraceMs: 40 }, child);
      await run.spawned;
      child.emit('error', new Error('first'));
      child.emit('error', new Error('second'));
      const result = await run.result;
      expect(result.outcome).toBe('error');
      expect(result.hint).toMatch(/first/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('uploadBuild releases the file when the budget is already spent', () => {
  it('openBuild refuses with a timeout after the signal aborted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tapflow-open-'));
    try {
      const file = join(dir, 'a.apk');
      await writeFile(file, 'x');
      const error = await openBuild(file, AbortSignal.abort()).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(TapflowUploadError);
      expect((error as TapflowUploadError).kind).toBe('timeout');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
