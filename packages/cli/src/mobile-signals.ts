import { DRAIN_MS, KILL_GRACE_MS } from '@flowctl/tapflow';

/**
 * The signals that stop a mobile command: Ctrl-C, a plain kill, a closed terminal, a quit (Ctrl-backslash), SIGUSR2 and
 * the timer signals SIGALRM, SIGVTALRM and SIGPROF. Each of them ends the process by default, which would orphan the detached `tapflow` child.
 */
export const STOP_SIGNALS = [
  'SIGINT',
  'SIGTERM',
  'SIGHUP',
  'SIGQUIT',
  'SIGUSR2',
  'SIGALRM',
  'SIGVTALRM',
  'SIGPROF',
] as const;

/** The seconds Tapflow may take to stop after the first signal (its kill grace plus the pipe drain time). */
export const STOP_WAIT_SECONDS = Math.ceil((KILL_GRACE_MS + DRAIN_MS) / 1000);

/** Raised by {@link raceAbort} when a stop signal arrived before the work finished. */
export class CancelledError extends Error {
  override readonly name = 'CancelledError';
}

/** What the command is doing, which decides what the stop notice says. */
export type Phase = 'setup' | 'upload' | 'run' | 'cleanup';

/** The stop state of one command: its signal aborts on the first stop signal; `dispose` removes the handlers. */
export interface StopSignals {
  readonly signal: AbortSignal;
  /** Tells which step the command is in, so the stop notice names it. */
  phase(next: Phase): void;
  dispose(): void;
}

/** Writes `text` to `stream` and never throws: a closed terminal or pipe must not end a command that is cleaning up. */
export function tell(stream: NodeJS.WriteStream, text: string): void {
  try {
    stream.write(text);
  } catch {
    return;
  }
}

const NOTICE: Record<Phase, string> = {
  setup: 'stopping; further signals are ignored',
  upload: 'stopping the upload; further signals are ignored',
  run: `stopping, waiting up to ${STOP_WAIT_SECONDS}s for tapflow to exit and cleaning up; further signals are ignored`,
  cleanup: 'stopping; finishing the cleanup; further signals are ignored',
};

/**
 * Listens for the {@link STOP_SIGNALS} until `dispose`; a signal this platform cannot listen to is skipped, never an error. The first one aborts `signal` and prints one best-effort line;
 * every later one is ignored on purpose, so a second Ctrl-C cannot kill flowctl while the detached `tapflow` child
 * still holds the token and the report directory has not been removed. The handlers stay until the caller has cleaned
 * up. A no-op `error` listener sits on stdout and stderr for the same time and one turn of the event loop longer
 * (removed in a `setImmediate` after `dispose`), so a closed terminal (EPIPE) cannot raise an unhandled error, not even
 * for the last write.
 */
export function stopOnSignals(): StopSignals {
  const control = new AbortController();
  let phase: Phase = 'setup';
  const quiet = (): void => undefined;
  const onSignal = (): void => {
    if (control.signal.aborted) return;
    control.abort();
    tell(process.stderr, `flowctl: ${NOTICE[phase]}\n`);
  };
  process.stdout.on('error', quiet);
  process.stderr.on('error', quiet);
  const registered: (typeof STOP_SIGNALS)[number][] = [];
  for (const s of STOP_SIGNALS)
    try {
      process.on(s, onSignal);
      registered.push(s);
    } catch {
      continue;
    }
  return {
    signal: control.signal,
    phase: (next) => {
      phase = next;
    },
    dispose: () => {
      for (const s of registered) process.off(s, onSignal);
      setImmediate(() => {
        process.stdout.off('error', quiet);
        process.stderr.off('error', quiet);
      });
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
