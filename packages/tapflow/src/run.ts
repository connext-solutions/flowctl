import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import {
  assertOptions,
  buildArgs,
  outcomeOfExit,
  type RunOptions,
  type RunOutcome,
} from './run-args.js';
import { redact, relayAddress } from './relay.js';
import { childEnv } from './child-env.js';

/** Time Tapflow gets to exit after SIGTERM before its process group is killed. */
export const KILL_GRACE_MS = 5000;
const TAIL_BYTES = 16 * 1024;

/** The part of a child process the runner uses; `node:child_process`'s `ChildProcess` fits. */
export type ChildLike = {
  readonly pid?: number | undefined;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  once(event: 'error', listener: (error: Error) => void): unknown;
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

class Tail {
  private text = '';

  push(chunk: Buffer | string): void {
    this.text += chunk.toString();
    if (this.text.length > TAIL_BYTES * 2)
      this.text = this.text.slice(-TAIL_BYTES);
  }

  value(secret: string): string {
    return redact(this.text.slice(-TAIL_BYTES), secret);
  }
}

function killGroup(child: ChildLike, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
}

/**
 * Runs `tapflow flow run` for the given flows and reports how the process ended.
 *
 * @remarks No shell is used and the token travels only in the `TAPFLOW_TOKEN` environment variable of the
 * child, never in argv. `env` is the base environment the caller offers; only the names in `CHILD_ENV_ALLOW` reach the child (see `childEnv`); `--relay` is always passed
 * because `flow run` ignores `TAPFLOW_RELAY_URL`. The child leads its own process group: on timeout or abort
 * the group gets SIGTERM, then SIGKILL after `killGraceMs` (default {@link KILL_GRACE_MS}). A timeout is an `error`, an abort is
 * `cancelled`. A missing `tapflow` binary is an `error` result with a hint, not an exception.
 * @throws {TapflowRunError} `invalid_input` when an option is unusable; nothing was spawned.
 * @see packages/tapflow/README.md
 */
export async function runFlows(options: RunOptions): Promise<RunResult> {
  assertOptions(options);
  const address = relayAddress(options.relayUrl, 'run');
  const bin = options.tapflowBin ?? 'tapflow';
  const started = Date.now();
  const out = new Tail();
  const err = new Tail();
  const base: SpawnArgs = {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: childEnv(options.env, { TAPFLOW_TOKEN: options.token }),
    detached: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const launch = options.spawnImpl ?? ((c, a, o) => spawn(c, [...a], o));
  const finishResult = (
    partial: Pick<RunResult, 'exitCode' | 'signal' | 'timedOut' | 'aborted'> & {
      outcome?: RunOutcome;
      hint?: string;
    },
  ): RunResult => ({
    outcome: partial.outcome ?? outcomeOfExit(partial.exitCode),
    exitCode: partial.exitCode,
    signal: partial.signal,
    timedOut: partial.timedOut,
    aborted: partial.aborted,
    durationMs: Date.now() - started,
    stdoutTail: out.value(options.token),
    stderrTail: err.value(options.token),
    ...(partial.hint === undefined ? {} : { hint: partial.hint }),
  });
  let child: ChildLike;
  try {
    child = launch(bin, buildArgs(options, address.ws), base);
  } catch (error) {
    const reason =
      error instanceof Error
        ? redact(error.message, options.token)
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
    let timedOut = false;
    let aborted = false;
    let closed = false;
    const budget = AbortSignal.timeout(options.timeoutMs);
    const stop = (): void => {
      if (closed) return;
      killGroup(child, 'SIGTERM');
      AbortSignal.timeout(
        options.killGraceMs ?? KILL_GRACE_MS,
      ).addEventListener(
        'abort',
        () => {
          if (!closed) killGroup(child, 'SIGKILL');
        },
        { once: true },
      );
    };
    const onTimeout = (): void => {
      timedOut = true;
      stop();
    };
    const onAbort = (): void => {
      aborted = true;
      stop();
    };
    const settle = (result: RunResult): void => {
      if (closed) return;
      closed = true;
      budget.removeEventListener('abort', onTimeout);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    budget.addEventListener('abort', onTimeout, { once: true });
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) onAbort();
    child.once('error', (error) => {
      const reason = redact(error.message, options.token);
      settle(
        finishResult({
          exitCode: null,
          signal: null,
          timedOut,
          aborted,
          outcome: 'error',
          hint: `Could not run ${bin}: ${reason}. Install Tapflow (https://www.tapflow.dev) or set the tapflow binary path.`,
        }),
      );
    });
    child.once('close', (code, signal) => {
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
      if (aborted)
        return settle(
          finishResult({
            exitCode: code,
            signal,
            timedOut,
            aborted,
            outcome: 'cancelled',
          }),
        );
      settle(finishResult({ exitCode: code, signal, timedOut, aborted }));
    });
  });
}
