import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import {
  assertOptions,
  buildArgs,
  outcomeOfExit,
  type RunOptions,
  type RunOutcome,
} from './run-args.js';
import { TapflowRunError } from './errors.js';
import { redact, safeReason } from './redact.js';
import { relayAddress } from './relay.js';
import {
  removeStaleReport,
  resolveRunPaths,
  type RunPaths,
} from './run-paths.js';
import { supervise, type Ended } from './supervise.js';
import { Tail } from './tail.js';
import { rememberSecret } from './secret-of.js';
import { childEnv } from './child-env.js';

/** Time Tapflow gets to exit after SIGTERM before its process group is killed. */
export const KILL_GRACE_MS = 5000;
/** Time the pipes get to close after the child exited, when `drainMs` is not given. */
export const DRAIN_MS = 2000;

/** The part of a child process the runner uses; `node:child_process`'s `ChildProcess` fits. */
export type ChildLike = {
  readonly pid?: number | undefined;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  on(event: 'error', listener: (error: Error) => void): unknown;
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
  readonly junitPath?: string;
  readonly artifactsDir?: string;
};

/**
 * Runs `tapflow flow run` for the given flows and reports how the process ended.
 *
 * @remarks No shell is used and the token travels only in the `TAPFLOW_TOKEN` environment variable of the
 * child, never in argv. `env` is the base environment the caller offers; only the names in `CHILD_ENV_ALLOW`
 * reach the child (see `childEnv`). `--relay` is always passed because `flow run` ignores
 * `TAPFLOW_RELAY_URL`. `relayUrl`, `tapflowBin`, `reportDir` and `device` must come from the trusted invoker,
 * never from a repository's own configuration without review: they decide what is executed and where the
 * token is sent.
 *
 * Paths: `junitPath` (must end in `.xml`) and `artifactsDir` are relative to the required `reportDir`, which
 * must be a dedicated, empty directory made for this run (there is no fallback to `cwd`); every component is
 * checked, none may start with a dot, `artifactsDir` must be new or empty, `junitPath` new or an empty file,
 * and `junitPath` may not lie inside `artifactsDir`. See `resolveRunPaths`. Flow files must exist under the
 * required `flowsRoot`, end in `.yaml`/`.yml` and are passed to Tapflow as absolute real paths. The result
 * carries the resolved absolute `junitPath` and `artifactsDir` (`artifactsDir` only when one was given; both
 * are absent for no run at all) and is resolved before an abort is honoured.
 *
 * The tails are cleaned, masked and neutralised (see `neutralizeTail`); a consumer that prints anything else
 * from the run to a CI log must do the same.
 *
 * Lifecycle (see `supervise`): the child leads its own process group. The first of timeout and abort is the
 * recorded cause; it sends SIGTERM once and SIGKILL after `killGraceMs` (default {@link KILL_GRACE_MS}). The
 * group is killed again when the child exits, and if a grandchild keeps the pipes open the run still settles
 * `drainMs` (default {@link DRAIN_MS}, independent of `killGraceMs`) after the exit, with the real exit code.
 * A grandchild that leaves the group (`setsid`) escapes the group kill; only its pipes are destroyed. A timeout is an `error`,
 * an abort is `cancelled`; a process that had already exited keeps its own exit-code mapping. A signal that
 * is already aborted gives `cancelled` without spawning. A missing `tapflow` binary is an `error` result with
 * a hint, not an exception.
 *
 * POSIX only (process groups). If the caller dies first the detached child is not stopped; pass `signal` and
 * abort it from the caller's own SIGINT/SIGTERM handler.
 * @throws {TapflowRunError} `invalid_input` when an option or a path is unusable; `unsupported_platform` on
 * Windows. Nothing was spawned.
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
  const isAborted = (): boolean => options.signal?.aborted === true;
  const finishResult = (
    partial: Pick<RunResult, 'exitCode' | 'signal' | 'timedOut' | 'aborted'> & {
      outcome?: RunOutcome;
      hint?: string;
      paths?: RunPaths;
    },
  ): RunResult => {
    out.end();
    err.end();
    return rememberSecret(
      {
        outcome: partial.outcome ?? outcomeOfExit(partial.exitCode),
        exitCode: partial.exitCode,
        signal: partial.signal,
        timedOut: partial.timedOut,
        aborted: partial.aborted,
        durationMs: Date.now() - started,
        stdoutTail: out.value(),
        stderrTail: err.value(),
        ...(partial.hint === undefined
          ? {}
          : { hint: redact(partial.hint, options.token) }),
        ...(partial.paths === undefined
          ? {}
          : {
              junitPath: partial.paths.junit,
              ...(partial.paths.artifacts === undefined
                ? {}
                : { artifactsDir: partial.paths.artifacts }),
            }),
      },
      options.token,
    );
  };
  const paths = await resolveRunPaths(options);
  const cancelledEarly = (): RunResult =>
    finishResult({
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: true,
      outcome: 'cancelled',
      hint: 'The run was cancelled before tapflow started.',
      paths,
    });
  if (isAborted()) return cancelledEarly();
  await removeStaleReport(paths.junit);
  if (isAborted()) return cancelledEarly();
  const budget = AbortSignal.timeout(options.timeoutMs);
  const base: SpawnArgs = {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: childEnv(options.env, { TAPFLOW_TOKEN: options.token }),
    detached: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const args = buildArgs(
    {
      ...options,
      flows: paths.flows,
      junitPath: paths.junit,
      ...(paths.artifacts === undefined
        ? {}
        : { artifactsDir: paths.artifacts }),
    },
    address.ws,
  );
  const launch = options.spawnImpl ?? ((c, a, o) => spawn(c, [...a], o));
  let child: ChildLike;
  try {
    child = launch(bin, args, base);
  } catch (error) {
    return finishResult({
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: false,
      outcome: 'error',
      hint: `Could not start ${bin}: ${error instanceof Error ? safeReason(error.message, options.token) : 'unknown error'}`,
      paths,
    });
  }
  child.stdout?.on('data', (c: Buffer | string) => out.push(c));
  child.stderr?.on('data', (c: Buffer | string) => err.push(c));
  const end = await supervise(child, {
    budget,
    signal: options.signal,
    graceMs: options.killGraceMs ?? KILL_GRACE_MS,
    drainMs: options.drainMs ?? DRAIN_MS,
  });
  return finishResult({
    ...describe(end, bin, options.timeoutMs, options.token),
    paths,
  });
}

function describe(end: Ended, bin: string, timeoutMs: number, token: string) {
  const base = {
    exitCode: end.code,
    signal: end.signal,
    timedOut: end.cause === 'timeout',
    aborted: end.cause === 'abort',
  };
  if (end.spawnError !== undefined)
    return {
      ...base,
      outcome: 'error' as const,
      hint: `Could not run ${bin}: ${safeReason(end.spawnError, token)}. Install Tapflow (https://www.tapflow.dev) or set the tapflow binary path.`,
    };
  if (end.lateError !== undefined)
    return {
      ...base,
      outcome: 'error' as const,
      hint: `${bin} reported an error and did not close: ${safeReason(end.lateError, token)}`,
    };
  if (end.cause === 'timeout')
    return {
      ...base,
      outcome: 'error' as const,
      hint: `tapflow did not finish within ${timeoutMs} ms and was stopped.`,
    };
  if (end.cause === 'abort') return { ...base, outcome: 'cancelled' as const };
  return base;
}
