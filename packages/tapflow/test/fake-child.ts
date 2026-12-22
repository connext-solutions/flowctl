import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  runFlows,
  type ChildLike,
  type RunOptions,
  type RunResult,
  type SpawnArgs,
} from '../src/index.js';

export const TOKEN = 'tflw_pat_supersecret';

export const reportDir = mkdtempSync(join(tmpdir(), 'tapflow-fake-'));
export const flowsRoot = mkdtempSync(join(tmpdir(), 'tapflow-flows-'));
mkdirSync(join(flowsRoot, 'flows'));
for (const name of ['login', 'pay'])
  writeFileSync(join(flowsRoot, 'flows', `${name}.yaml`), 'steps: []\n');

export const base: RunOptions = {
  relayUrl: 'ws://relay.lan:8080',
  token: TOKEN,
  device: 'iPhone 15',
  buildId: 'bld_1',
  flows: ['flows/login.yaml', 'flows/pay.yaml'],
  junitPath: 'junit.xml',
  reportDir,
  flowsRoot,
  timeoutMs: 5000,
  env: { PATH: '/usr/bin' },
};

/** A child process stand-in; `dies` makes it close when it is sent that signal. */
export class FakeChild extends EventEmitter {
  pid = undefined;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kills: string[] = [];
  dies: NodeJS.Signals | undefined = 'SIGTERM';

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.kills.push(signal);
    if (signal === this.dies || signal === 'SIGKILL')
      queueMicrotask(() => this.end(null, signal));
    return true;
  }

  end(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }
}

export type Call = {
  command: string;
  args: readonly string[];
  options: SpawnArgs;
};

/** Starts `runFlows` with a fake child and resolves `spawned` once the child exists. */
export function start(
  patch: Partial<RunOptions> = {},
  child = new FakeChild(),
) {
  const calls: Call[] = [];
  let ready: () => void = () => undefined;
  const spawned = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const result: Promise<RunResult> = runFlows({
    ...base,
    ...patch,
    spawnImpl: (command, args, options): ChildLike => {
      calls.push({ command, args, options });
      queueMicrotask(ready);
      return child as unknown as ChildLike;
    },
  });
  return { child, calls, spawned, result };
}
