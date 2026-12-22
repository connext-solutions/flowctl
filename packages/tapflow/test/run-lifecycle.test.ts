import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  runFlows,
  TapflowRunError,
  type ChildLike,
  type RunOptions,
} from '../src/index.js';
import { base, FakeChild, start, TOKEN } from './fake-child.js';

const sleep = (ms: number): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe('runFlows with an injected spawn', () => {
  it('spawns without a shell, in its own group, with the token only in env', async () => {
    const run = start({ tapflowBin: '/opt/tapflow' });
    await run.spawned;
    run.child.stdout.write(`log ${TOKEN}`);
    run.child.end(0);
    const result = await run.result;
    expect(result).toMatchObject({
      outcome: 'passed',
      exitCode: 0,
      timedOut: false,
      aborted: false,
    });
    expect(result.stdoutTail).toBe('log ***');
    const [call] = run.calls;
    expect(call?.command).toBe('/opt/tapflow');
    expect(call?.options).toMatchObject({ shell: false, detached: true });
    expect(call?.args.join('\n')).not.toContain(TOKEN);
    expect(call?.args).toContain('--relay=ws://relay.lan:8080');
  });

  it('drops env names outside the allowlist', async () => {
    const run = start({
      env: {
        PATH: '/usr/bin',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        TAPFLOW_TOKEN: 'old',
      },
    });
    await run.spawned;
    run.child.end(0);
    await run.result;
    expect(run.calls[0]?.options.env).toEqual({
      PATH: '/usr/bin',
      TAPFLOW_TOKEN: TOKEN,
    });
  });

  it.each([
    [1, 'failed'],
    [2, 'error'],
    [130, 'cancelled'],
    [9, 'error'],
  ])('exit %i is %s', async (code, outcome) => {
    const run = start();
    await run.spawned;
    run.child.end(code);
    expect((await run.result).outcome).toBe(outcome);
  });

  it('treats a signal death without abort as an error', async () => {
    const run = start();
    await run.spawned;
    run.child.end(null, 'SIGSEGV');
    expect(await run.result).toMatchObject({
      outcome: 'error',
      exitCode: null,
      signal: 'SIGSEGV',
    });
  });

  it('turns a spawn error into an error result with an install hint', async () => {
    const run = start();
    await run.spawned;
    run.child.emit('error', new Error(`spawn tapflow ENOENT ${TOKEN}`));
    const result = await run.result;
    expect(result.outcome).toBe('error');
    expect(result.hint).toMatch(/Install Tapflow/);
    expect(result.hint).not.toContain(TOKEN);
  });

  it('turns a thrown spawn into an error result with a hint', async () => {
    const result = await runFlows({
      ...base,
      spawnImpl: () => {
        throw new Error(`EACCES ${TOKEN}`);
      },
    });
    expect(result.outcome).toBe('error');
    expect(result.hint).toMatch(/Could not start/);
    expect(result.hint).not.toContain(TOKEN);
  });

  it('refuses unusable options before spawning', async () => {
    let spawned = 0;
    const spawnImpl = (): ChildLike => {
      spawned += 1;
      return new FakeChild() as unknown as ChildLike;
    };
    const bad: Partial<RunOptions>[] = [
      { token: '' },
      { flows: [] },
      { flows: ['--evil'] },
      { flows: ['a\nb'] },
      { device: '--x' },
      { device: '' },
      { device: 'a;rm' },
      { device: 'a\nb' },
      { device: 'x'.repeat(129) },
      { buildId: '--x' },
      { buildId: 'a b' },
      { junitPath: '-x' },
      { artifactsDir: '-x' },
      { timeoutMs: 0 },
      { timeoutMs: -1 },
      { timeoutMs: 1.5 },
      { timeoutMs: Number.NaN },
      { timeoutMs: 2 ** 31 },
      { timeoutMs: Infinity },
      { killGraceMs: 0 },
      { killGraceMs: 2 ** 31 },
      { relayUrl: 'ws://u:p@h' },
      { relayUrl: 'junk' },
    ];
    for (const patch of bad)
      await expect(
        runFlows({ ...base, ...patch, spawnImpl }),
      ).rejects.toBeInstanceOf(TapflowRunError);
    expect(spawned).toBe(0);
  });
});

describe('runFlows lifecycle', () => {
  it('reports cancelled without spawning when the signal is already aborted', async () => {
    const run = start({ signal: AbortSignal.abort() });
    expect(await run.result).toMatchObject({
      outcome: 'cancelled',
      aborted: true,
      exitCode: null,
    });
    expect(run.calls).toHaveLength(0);
  });

  it('timeout first: the later abort changes nothing and SIGTERM is sent once', async () => {
    const controller = new AbortController();
    const run = start(
      { timeoutMs: 30, signal: controller.signal },
      Object.assign(new FakeChild(), { dies: undefined }),
    );
    await run.spawned;
    await sleep(80);
    controller.abort();
    run.child.end(null, 'SIGTERM');
    expect(await run.result).toMatchObject({
      outcome: 'error',
      timedOut: true,
      aborted: false,
    });
    expect(run.child.kills).toEqual(['SIGTERM']);
  });

  it('abort first: the later timeout changes nothing and SIGTERM is sent once', async () => {
    const controller = new AbortController();
    const run = start(
      { timeoutMs: 60, signal: controller.signal },
      Object.assign(new FakeChild(), { dies: undefined }),
    );
    await run.spawned;
    controller.abort();
    controller.abort();
    await sleep(120);
    run.child.end(null, 'SIGTERM');
    expect(await run.result).toMatchObject({
      outcome: 'cancelled',
      aborted: true,
      timedOut: false,
    });
    expect(run.child.kills).toEqual(['SIGTERM']);
  });

  it('abort sends SIGTERM then SIGKILL to a child that ignores SIGTERM', async () => {
    const child = Object.assign(new FakeChild(), { dies: undefined });
    const controller = new AbortController();
    const run = start({ signal: controller.signal, killGraceMs: 40 }, child);
    await run.spawned;
    controller.abort();
    await sleep(120);
    expect(child.kills).toEqual(['SIGTERM', 'SIGKILL']);
    child.end(null, 'SIGKILL');
    expect(await run.result).toMatchObject({
      outcome: 'cancelled',
      aborted: true,
    });
  });

  it('a timeout stops the child and reports an error', async () => {
    const run = start({ timeoutMs: 30 });
    const result = await run.result;
    expect(result).toMatchObject({ outcome: 'error', timedOut: true });
    expect(result.hint).toMatch(/30 ms/);
    expect(run.child.kills[0]).toBe('SIGTERM');
  });

  it('does not escalate after the run has settled', async () => {
    const run = start({ timeoutMs: 20, killGraceMs: 40 });
    await run.result;
    await sleep(120);
    expect(run.child.kills).toEqual(['SIGTERM']);
  });

  it('keeps the real exit code when the child exited before the timer fired', async () => {
    const run = start({ timeoutMs: 40 });
    await run.spawned;
    run.child.emit('exit', 1, null);
    run.child.stdout.end();
    run.child.stderr.end();
    run.child.emit('close', 1, null);
    expect(await run.result).toMatchObject({
      outcome: 'failed',
      timedOut: false,
      exitCode: 1,
    });
    expect(run.child.kills).toEqual([]);
  });

  it('ignores an abort after the run has finished', async () => {
    const controller = new AbortController();
    const run = start({ signal: controller.signal });
    await run.spawned;
    run.child.end(0);
    const result = await run.result;
    controller.abort();
    expect(result).toMatchObject({ outcome: 'passed', aborted: false });
    expect(run.child.kills).toEqual([]);
  });

  it('deletes a stale report before spawning', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tapflow-stale-'));
    const junitPath = join(dir, 'junit.xml');
    await writeFile(junitPath, '<testsuite><testcase name="old"/></testsuite>');
    const run = start({ junitPath, reportDir: dir });
    await run.spawned;
    expect(existsSync(junitPath)).toBe(false);
    run.child.end(0);
    await run.result;
    await rm(dir, { recursive: true, force: true });
  });
});
