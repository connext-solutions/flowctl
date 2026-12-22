import { TapflowRunError } from './errors.js';
import {
  hasControl,
  ID_PATTERN,
  isTimerMs,
  isUsableToken,
  TOKEN_REFUSED,
} from './relay.js';
import type { SpawnFn } from './run.js';

const MAX_FLOWS = 200;
const DEVICE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._ :()-]{0,127}$/;

/** How a `tapflow flow run` ended. */
export type RunOutcome = 'passed' | 'failed' | 'error' | 'cancelled';

/** Input of {@link runFlows}. */
export type RunOptions = {
  readonly relayUrl: string;
  readonly token: string;
  readonly device: string;
  readonly buildId: string;
  readonly flows: readonly string[];
  readonly junitPath: string;
  readonly artifactsDir?: string;
  readonly record?: boolean;
  readonly tapflowBin?: string;
  readonly timeoutMs: number;
  readonly env: Record<string, string | undefined>;
  /** Working directory of the child; it never decides where reports go. */
  readonly cwd?: string;
  /** Required: a dedicated, empty directory made for this run (see `resolveRunPaths`). */
  readonly reportDir: string;
  /** Required: the absolute directory the flow files must be inside. */
  readonly flowsRoot: string;
  readonly signal?: AbortSignal;
  readonly killGraceMs?: number;
  readonly drainMs?: number;
  readonly spawnImpl?: SpawnFn;
};

/**
 * Maps a `tapflow flow run` exit code to an outcome.
 *
 * @remarks 0 passed, 1 a product failure, 2 an environment or usage error, 130 and 143 a cancellation.
 * Anything else, and a missing code (killed by a signal), is an error: a pass is never guessed.
 */
export function outcomeOfExit(code: number | null): RunOutcome {
  if (code === 0) return 'passed';
  if (code === 1) return 'failed';
  if (code === 130 || code === 143) return 'cancelled';
  return 'error';
}

/**
 * Builds the argument vector of `tapflow flow run`; the token is never part of it.
 *
 * @remarks Options use the `--name=value` form and the flow files come last as plain positionals. There is no
 * bare `--`: Tapflow's parser (cac) would not treat what follows it as flow files. Option injection is
 * prevented by `assertOptions`, which rejects any flow path that starts with `-`.
 */
export function buildArgs(options: RunOptions, relayWs: string): string[] {
  const args = [
    'flow',
    'run',
    `--relay=${relayWs}`,
    `--device=${options.device}`,
    `--build=${options.buildId}`,
    `--junit=${options.junitPath}`,
  ];
  if (options.artifactsDir !== undefined)
    args.push(`--artifacts=${options.artifactsDir}`);
  if (options.record === false) args.push('--no-record');
  args.push(...options.flows);
  return args;
}

/**
 * Checks every option of {@link RunOptions} before anything is spawned.
 *
 * @remarks Paths and the device are refused when they could be read as an option (leading `-`), are empty or
 * hold control characters; the device and build id must match fixed patterns; `timeoutMs`, `killGraceMs` and `drainMs`
 * must be integers from 1 to 2147483647 (the range a timer holds).
 * @throws {TapflowRunError} `invalid_input` with a message that names the option.
 */
export function assertOptions(options: RunOptions): void {
  const fail = (message: string): never => {
    throw new TapflowRunError('invalid_input', message);
  };
  if (!isUsableToken(options.token)) fail(TOKEN_REFUSED);
  if (typeof options.reportDir !== 'string' || options.reportDir === '')
    fail(
      'reportDir is required: pass a dedicated, empty directory made for this run.',
    );
  if (typeof options.flowsRoot !== 'string' || options.flowsRoot === '')
    fail(
      'flowsRoot is required: pass the absolute directory the flow files are in.',
    );
  if (options.flows.length === 0 || options.flows.length > MAX_FLOWS)
    fail(`Give between 1 and ${MAX_FLOWS} flow files.`);
  const paths = [
    ...options.flows,
    options.junitPath,
    ...(options.artifactsDir === undefined ? [] : [options.artifactsDir]),
  ];
  if (paths.some((p) => p === '' || p.startsWith('-') || hasControl(p)))
    fail(
      'Flow, report and artifact paths must be non-empty, must not start with "-" and must not hold control characters.',
    );
  if (!DEVICE_PATTERN.test(options.device))
    fail(
      'The device name must be 1 to 128 characters of letters, digits, spaces and . _ : ( ) -, starting with a letter or digit.',
    );
  if (!ID_PATTERN.test(options.buildId))
    fail('The build id has an unexpected format.');
  if (!isTimerMs(options.timeoutMs))
    fail('timeoutMs must be an integer from 1 to 2147483647.');
  if (options.killGraceMs !== undefined && !isTimerMs(options.killGraceMs))
    fail('killGraceMs must be an integer from 1 to 2147483647.');
  if (options.drainMs !== undefined && !isTimerMs(options.drainMs))
    fail('drainMs must be an integer from 1 to 2147483647.');
}
