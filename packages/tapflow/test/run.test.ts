import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  buildArgs,
  childEnv,
  outcomeOfExit,
  runFlows,
  TapflowRunError,
  type ChildLike,
  type RunOptions,
  type SpawnArgs,
} from '../src/index.js';

const TOKEN = 'tflw_pat_supersecret';
const base: RunOptions = {
  relayUrl: 'ws://relay.lan:8080',
  token: TOKEN,
  device: 'iPhone 15',
  buildId: 'bld_1',
  flows: ['flows/login.yaml', 'flows/pay.yaml'],
  junitPath: 'out/junit.xml',
  timeoutMs: 5000,
  env: { PATH: '/usr/bin' },
};

class FakeChild extends EventEmitter {
  pid = undefined;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kills: string[] = [];
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.kills.push(signal);
    return true;
  }
  end(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}
const fake =
  (
    child: FakeChild,
    calls: {
      command: string;
      args: readonly string[];
      options: SpawnArgs;
    }[] = [],
  ) =>
  (command: string, args: readonly string[], options: SpawnArgs): ChildLike => {
    calls.push({ command, args, options });
    return child as unknown as ChildLike;
  };

describe('outcomeOfExit', () => {
  it.each([
    [0, 'passed'],
    [1, 'failed'],
    [2, 'error'],
    [130, 'cancelled'],
    [143, 'cancelled'],
    [3, 'error'],
    [127, 'error'],
    [null, 'error'],
  ])('maps %s to %s', (code, outcome) =>
    expect(outcomeOfExit(code)).toBe(outcome),
  );
});

describe('childEnv', () => {
  it('keeps only allowlisted names and lets extra win', () => {
    const env = childEnv(
      {
        PATH: '/bin',
        HOME: '/h',
        AWS_SECRET_ACCESS_KEY: 'x',
        GITHUB_TOKEN: 'y',
        TZ: undefined,
      },
      { TAPFLOW_TOKEN: 't' },
    );
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', TAPFLOW_TOKEN: 't' });
    expect(childEnv({ PATH: '/a' }, { PATH: '/b' }).PATH).toBe('/b');
  });
});

describe('buildArgs', () => {
  it('builds the flow run command with the ws relay and no token', () => {
    const args = buildArgs(
      { ...base, artifactsDir: '.tapflow/art', record: false },
      'ws://relay.lan:8080',
    );
    expect(args).toEqual([
      'flow',
      'run',
      '--relay=ws://relay.lan:8080',
      '--device=iPhone 15',
      '--build=bld_1',
      '--junit=out/junit.xml',
      '--artifacts=.tapflow/art',
      '--no-record',
      'flows/login.yaml',
      'flows/pay.yaml',
    ]);
    expect(args.join(' ')).not.toContain(TOKEN);
  });

  it('has no bare -- and ends with the flows as plain positionals', () => {
    const args = buildArgs(base, 'ws://relay.lan:8080');
    expect(args).not.toContain('--');
    expect(args.slice(-base.flows.length)).toEqual(base.flows);
    for (const flow of args.slice(-base.flows.length))
      expect(flow.startsWith('-')).toBe(false);
  });
});

describe('runFlows with an injected spawn', () => {
  it('drops env names outside the allowlist', async () => {
    const child = new FakeChild();
    const calls: {
      command: string;
      args: readonly string[];
      options: SpawnArgs;
    }[] = [];
    const pending = runFlows({
      ...base,
      env: {
        PATH: '/usr/bin',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        TAPFLOW_TOKEN: 'old',
      },
      spawnImpl: fake(child, calls),
    });
    child.end(0);
    await pending;
    const env = calls[0]?.options.env ?? {};
    expect(env).toEqual({ PATH: '/usr/bin', TAPFLOW_TOKEN: TOKEN });
  });

  it('spawns without a shell, in its own group, with the token only in env', async () => {
    const child = new FakeChild();
    const calls: {
      command: string;
      args: readonly string[];
      options: SpawnArgs;
    }[] = [];
    const pending = runFlows({
      ...base,
      tapflowBin: '/opt/tapflow',
      spawnImpl: fake(child, calls),
    });
    child.stdout.write(`log ${TOKEN}`);
    child.end(0);
    const result = await pending;
    expect(result).toMatchObject({
      outcome: 'passed',
      exitCode: 0,
      timedOut: false,
      aborted: false,
    });
    expect(result.stdoutTail).toBe('log ***');
    const [call] = calls;
    expect(call?.command).toBe('/opt/tapflow');
    expect(call?.options).toMatchObject({ shell: false, detached: true });
    expect(call?.options.env).toMatchObject({
      PATH: '/usr/bin',
      TAPFLOW_TOKEN: TOKEN,
    });
    expect(call?.args.join('\n')).not.toContain(TOKEN);
    expect(call?.args).toContain('--relay=ws://relay.lan:8080');
  });

  it.each([
    [1, 'failed'],
    [2, 'error'],
    [130, 'cancelled'],
    [9, 'error'],
  ])('exit %i is %s', async (code, outcome) => {
    const child = new FakeChild();
    const pending = runFlows({ ...base, spawnImpl: fake(child) });
    child.end(code);
    expect((await pending).outcome).toBe(outcome);
  });

  it('treats a signal death without abort as an error', async () => {
    const child = new FakeChild();
    const pending = runFlows({ ...base, spawnImpl: fake(child) });
    child.end(null, 'SIGSEGV');
    expect(await pending).toMatchObject({
      outcome: 'error',
      exitCode: null,
      signal: 'SIGSEGV',
    });
  });

  it('stops the process and reports an error on timeout', async () => {
    const child = new FakeChild();
    const result = await runFlows({
      ...base,
      timeoutMs: 30,
      spawnImpl: (...a) => {
        const c = fake(child)(...a);
        child.kill = (s = 'SIGTERM') => {
          child.kills.push(s);
          queueMicrotask(() => child.end(null, 'SIGTERM'));
          return true;
        };
        return c;
      },
    });
    expect(result).toMatchObject({ outcome: 'error', timedOut: true });
    expect(result.hint).toMatch(/30 ms/);
    expect(child.kills[0]).toBe('SIGTERM');
  });

  it('reports cancelled when the signal aborts, also when already aborted', async () => {
    for (const early of [false, true]) {
      const child = new FakeChild();
      child.kill = (s = 'SIGTERM') => {
        child.kills.push(s);
        queueMicrotask(() => child.end(null, 'SIGTERM'));
        return true;
      };
      const controller = new AbortController();
      if (early) controller.abort();
      const pending = runFlows({
        ...base,
        signal: controller.signal,
        spawnImpl: fake(child),
      });
      if (!early) controller.abort();
      expect(await pending).toMatchObject({
        outcome: 'cancelled',
        aborted: true,
      });
    }
  });

  it('turns a spawn error into an error result with an install hint', async () => {
    const child = new FakeChild();
    const pending = runFlows({ ...base, spawnImpl: fake(child) });
    child.emit('error', new Error(`spawn tapflow ENOENT ${TOKEN}`));
    const result = await pending;
    expect(result.outcome).toBe('error');
    expect(result.hint).toMatch(/Install Tapflow/);
    expect(result.hint).not.toContain(TOKEN);
  });

  it('turns a thrown spawn into an error result', async () => {
    const result = await runFlows({
      ...base,
      spawnImpl: () => {
        throw new Error('EACCES');
      },
    });
    expect(result).toMatchObject({ outcome: 'error' });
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
