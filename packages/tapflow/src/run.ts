import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import type { Readable } from 'node:stream';
import {
  assertOptions,
  buildArgs,
  outcomeOfExit,
  type RunOptions,
  type RunOutcome,
} from './run-args.js';
import { TapflowRunError } from './errors.js';
import { redact, relayAddress, stripControl } from './relay.js';
import { Tail } from './tail.js';
import { childEnv } from './child-env.js';

/** Time Tapflow gets to exit after SIGTERM before its process group is killed. */
export const KILL_GRACE_MS = 5000;

/** The part of a child process the runner uses; `node:child_process`'s `ChildProcess` fits. */
export type ChildLike = {
  readonly pid?: number | undefined;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  once(event: 'error', listener: (error: Error) => void): unknown;
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  once(
    event: 'close',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  kill(signal?: NodeJS.Signals): boolean;
};

/** Options the runner passes to the spawn function. */
export type SpawnArgs = {
  readonly cwd?: string;
  readonly env: Record<string, string | undefined>;
  readonly detached: true;
  readonly shell: false;
  readonly stdio: ['ignore', 'pipe', 'pipe'];
};

/** Seam for tests: starts a process like `child_process.spawn` without a shell. */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnArgs,
) => ChildLike;

/** What happened to the `tapflow` process. */
export type RunResult = {
  readonly outcome: RunOutcome;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly durationMs: number;
  readonly stdoutTail: string;
  readonly stderrTail: string;
  readonly hint?: string;
};

function killGroup(child: ChildLike, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
}

function reapGroup(child: ChildLike): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    return;
  }
}

async function removeStaleReport(options: RunOptions): Promise<void> {
  try {
    await rm(resolvePath(options.cwd ?? '.', options.junitPath), {
      force: true,
    });
  } catch {
    throw new TapflowRunError(
      'invalid_input',
      'The previous JUnit report cannot be removed; choose a junitPath that is a file path you can write.',
    );
  }
}

/**
 * Runs `tapflow flow run` for the given flows and reports how the process ended.
 *
 * @remarks No shell is used and the token travels only in the `TAPFLOW_TOKEN` environment variable of the
 * child, never in argv. `env` is the base environment the caller offers; only the names in `CHILD_ENV_ALLOW`
 * reach the child (see `childEnv`). `--relay` is always passed because `flow run` ignores `TAPFLOW_RELAY_URL`.
 * The file at `junitPath` is deleted before the spawn, so a report that exists afterwards was written by this
 * run.
 *
 * Lifecycle: the child leads its own process group. The first of timeout and abort is the one recorded; it
 * sends SIGTERM to the group once and SIGKILL after `killGraceMs` (default {@link KILL_GRACE_MS}) if the child
 * is still running. Whenever the child closes, the group gets a final SIGKILL, so grandchildren (a simulator
 * bridge, `adb`) never outlive the run. A timeout is an `error`, an abort is `cancelled`; a process that had
 * already exited when the timer fired keeps its own exit-code mapping. A signal that is already aborted gives
 * `cancelled` without spawning. A missing `tapflow` binary is an `error` result with a hint, not an
 * exception.
 *
 * POSIX only (process groups). If the caller dies first the detached child is not stopped; pass `signal` and
 * abort it from the caller's own SIGINT/SIGTERM handler.
 * @throws {TapflowRunError} `invalid_input` when an option is unusable or the old report cannot be removed;
 * `unsupported_platform` on Windows. Nothing was spawned.
 */
export async function runFlows(options: RunOptions): Promise<RunResult> {
  assertOptions(options);
  if (process.platform === 'win32')
    throw new TapflowRunError(
      'unsupported_platform',
      'runFlows needs POSIX process groups and does not support Windows; run it on macOS or Linux.',
    );
  const address = relayAddress(options.relayUrl, 'run');
  const bin = options.tapflowBin ?? 'tapflow';
  const started = Date.now();
  const out = new Tail(options.token);
  const err = new Tail(options.token);
  const finishResult = (
    partial: Pick<RunResult, 'exitCode' | 'signal' | 'timedOut' | 'aborted'> & {
      outcome?: RunOutcome;
      hint?: string;
    },
  ): RunResult => {
    out.end();
    err.end();
    return {
      outcome: partial.outcome ?? outcomeOfExit(partial.exitCode),
      exitCode: partial.exitCode,
      signal: partial.signal,
      timedOut: partial.timedOut,
      aborted: partial.aborted,
      durationMs: Date.now() - started,
      stdoutTail: out.value(),
      stderrTail: err.value(),
      ...(partial.hint === undefined ? {} : { hint: partial.hint }),
    };
  };
  if (options.signal?.aborted === true)
    return finishResult({
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: true,
      outcome: 'cancelled',
      hint: 'The run was cancelled before tapflow started.',
    });
  await removeStaleReport(options);
  const budget = AbortSignal.timeout(options.timeoutMs);
  const base: SpawnArgs = {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: childEnv(options.env, { TAPFLOW_TOKEN: options.token }),
    detached: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const launch = options.spawnImpl ?? ((c, a, o) => spawn(c, [...a], o));
  let child: ChildLike;
  try {
    child = launch(bin, buildArgs(options, address.ws), base);
  } catch (error) {
    const reason =
      error instanceof Error
        ? redact(stripControl(error.message), options.token)
        : 'unknown error';
    return finishResult({
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: false,
      outcome: 'error',
      hint: `Could not start ${bin}: ${reason}`,
    });
  }
  child.stdout?.on('data', (c: Buffer | string) => out.push(c));
  child.stderr?.on('data', (c: Buffer | string) => err.push(c));
  return new Promise<RunResult>((resolve) => {
    let cause: 'timeout' | 'abort' | undefined;
    let exited = false;
    let settled = false;
    const stop = (why: 'timeout' | 'abort'): void => {
      if (cause !== undefined || exited || settled) return;
      cause = why;
      killGroup(child, 'SIGTERM');
      AbortSignal.timeout(
        options.killGraceMs ?? KILL_GRACE_MS,
      ).addEventListener(
        'abort',
        () => {
          if (!settled) killGroup(child, 'SIGKILL');
        },
        { once: true },
      );
    };
    const onTimeout = (): void => stop('timeout');
    const onAbort = (): void => stop('abort');
    const settle = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      budget.removeEventListener('abort', onTimeout);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    budget.addEventListener('abort', onTimeout, { once: true });
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) onAbort();
    child.once('exit', () => {
      exited = true;
    });
    child.once('error', (error) => {
      if (child.pid !== undefined) {
        killGroup(child, 'SIGKILL');
        return;
      }
      const reason = redact(stripControl(error.message), options.token);
      settle(
        finishResult({
          exitCode: null,
          signal: null,
          timedOut: false,
          aborted: false,
          outcome: 'error',
          hint: `Could not run ${bin}: ${reason}. Install Tapflow (https://www.tapflow.dev) or set the tapflow binary path.`,
        }),
      );
    });
    child.once('close', (code, signal) => {
      reapGroup(child);
      const timedOut = cause === 'timeout';
      const aborted = cause === 'abort';
      if (timedOut)
        return settle(
          finishResult({
            exitCode: code,
            signal,
            timedOut,
            aborted,
            outcome: 'error',
            hint: `tapflow did not finish within ${options.timeoutMs} ms and was stopped.`,
          }),
        );
      settle(
        finishResult({
          exitCode: code,
          signal,
          timedOut,
          aborted,
          ...(aborted ? { outcome: 'cancelled' as const } : {}),
        }),
      );
    });
  });
}
