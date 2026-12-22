import type { ChildLike } from './run.js';

/** Why the supervisor stopped the child: the first of the two to fire. */
export type StopCause = 'timeout' | 'abort';

/** How the supervised process ended. */
export type Ended = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly cause?: StopCause;
  readonly spawnError?: string;
  readonly lateError?: string;
};

/** Timing and cancellation inputs of {@link supervise}. */
export type SuperviseOptions = {
  readonly budget: AbortSignal;
  readonly signal?: AbortSignal | undefined;
  readonly graceMs: number;
  readonly drainMs: number;
};

const isGroupPid = (pid: number | undefined): pid is number =>
  Number.isInteger(pid) && pid !== undefined && pid > 1 && pid !== process.pid;

/**
 * Sends `signal` to the child's process group.
 *
 * @remarks Only a pid that is an integer above 1 and not this process is ever negated; any other pid (0 would
 * address our own group) is ignored. A child without a pid (a test double, a failed spawn) gets `child.kill`.
 */
export function killGroup(child: ChildLike, signal: NodeJS.Signals): void {
  if (child.pid === undefined) {
    child.kill(signal);
    return;
  }
  if (!isGroupPid(child.pid)) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    return;
  }
}

/** Final SIGKILL of the group once the direct child is gone; never touches a child without a real pid. */
export function reapGroup(child: ChildLike): void {
  if (isGroupPid(child.pid)) killGroup(child, 'SIGKILL');
}

/**
 * Watches one child process until it is over, whatever its pipes do.
 *
 * @remarks The first of the timeout and the abort is the only recorded cause; it sends SIGTERM once and
 * SIGKILL after `graceMs`. When the child exits the group is killed at once (the pid-reuse window stays
 * short) and, if `close` does not follow within `drainMs` because a grandchild keeps the pipes open, the pipes
 * are destroyed and the run settles with the real exit code. A timeout or abort after the exit does not
 * change the outcome: it kills the group, destroys the pipes and settles with the real exit code. A late
 * `error` with a pid kills the group and settles after `graceMs` if no `close` follows; a second `error` is
 * ignored (the listener never throws). A spawn failure (`error` without a pid) settles at once. The SIGKILL
 * escalation is skipped once the child has exited. The timers are `AbortSignal.timeout` timers, which do not
 * keep the event loop alive by themselves: the child handle and its open pipes do, until the pipes are
 * destroyed at the end.
 */
export function supervise(
  child: ChildLike,
  options: SuperviseOptions,
): Promise<Ended> {
  return new Promise<Ended>((resolve) => {
    let cause: StopCause | undefined;
    let exited:
      | { code: number | null; signal: NodeJS.Signals | null }
      | undefined;
    let settled = false;
    const later = (ms: number, run: () => void): void => {
      AbortSignal.timeout(ms).addEventListener(
        'abort',
        () => {
          if (!settled) run();
        },
        { once: true },
      );
    };
    const destroyPipes = (): void => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const onTimeout = (): void => stop('timeout');
    const onAbort = (): void => stop('abort');
    const settle = (end: Ended): void => {
      if (settled) return;
      settled = true;
      options.budget.removeEventListener('abort', onTimeout);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ ...end, ...(cause === undefined ? {} : { cause }) });
    };
    const finishExited = (): void => {
      reapGroup(child);
      destroyPipes();
      settle({ code: exited?.code ?? null, signal: exited?.signal ?? null });
    };
    function stop(why: StopCause): void {
      if (settled) return;
      if (exited !== undefined) return finishExited();
      if (cause !== undefined) return;
      cause = why;
      killGroup(child, 'SIGTERM');
      later(options.graceMs, () => {
        if (exited === undefined) killGroup(child, 'SIGKILL');
      });
    }
    options.budget.addEventListener('abort', onTimeout, { once: true });
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) onAbort();
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      reapGroup(child);
      later(options.drainMs, finishExited);
    });
    child.on('error', (error) => {
      if (settled) return;
      if (child.pid === undefined)
        return settle({ code: null, signal: null, spawnError: error.message });
      reapGroup(child);
      later(options.graceMs, () => {
        destroyPipes();
        settle({
          code: exited?.code ?? null,
          signal: exited?.signal ?? null,
          lateError: error.message,
        });
      });
    });
    child.once('close', (code, signal) => {
      reapGroup(child);
      settle({ code, signal });
    });
  });
}
