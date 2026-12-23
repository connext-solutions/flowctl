import { DRAIN_MS, KILL_GRACE_MS } from '@flowctl/tapflow';

/** The signals that stop a mobile command: Ctrl-C, a plain kill and a closed terminal. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** The seconds Tapflow may take to stop after the first signal (its kill grace plus the pipe drain time). */
export const STOP_WAIT_SECONDS = Math.ceil((KILL_GRACE_MS + DRAIN_MS) / 1000);

/** Raised by {@link raceAbort} when a stop signal arrived before the work finished. */
export class CancelledError extends Error {
  override readonly name = 'CancelledError';
}

/** The stop state of one command: its signal aborts on the first stop signal; `dispose` removes the handlers. */
export interface StopSignals {
  readonly signal: AbortSignal;
  dispose(): void;
}

/**
 * Listens for SIGINT, SIGTERM and SIGHUP until `dispose`. The first one aborts `signal` and prints one line; every
 * later one is ignored on purpose, so a second Ctrl-C cannot kill flowctl while the detached `tapflow` child still
 * holds the token and the report directory has not been removed. The handlers stay until the caller has cleaned up.
 */
export function stopOnSignals(): StopSignals {
  const control = new AbortController();
  const onSignal = (): void => {
    if (control.signal.aborted) return;
    control.abort();
    process.stderr.write(
      `flowctl: stopping, waiting up to ${STOP_WAIT_SECONDS}s for tapflow to exit and cleaning up; further signals are ignored\n`,
    );
  };
  for (const s of STOP_SIGNALS) process.on(s, onSignal);
  return {
    signal: control.signal,
    dispose: () => {
      for (const s of STOP_SIGNALS) process.off(s, onSignal);
    },
  };
}

/**
 * Settles with `work`, or rejects with {@link CancelledError} as soon as `signal` aborts. The work is not cancelled
 * by this; give it the same signal where it can take one.
 */
export function raceAbort<T>(
  signal: AbortSignal,
  work: Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new CancelledError('stopped by a signal'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', stop);
    });
  });
}
