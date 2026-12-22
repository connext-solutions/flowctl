import {
  ConfigError,
  type LoadedConfig,
  resolveEnv,
  resolveTapflow,
  type ResolvedTapflow,
  RunError,
  tokenEnvState,
  TrustError,
} from '@flowctl/core';
import { redact, TapflowRunError, TapflowUploadError } from '@flowctl/tapflow';
import type { Values } from './argv.js';
import type { CliDeps } from './deps.js';
import { describeUnknown } from './report-error.js';

/** The longest budget `--timeout` accepts: one day. */
export const MAX_TIMEOUT_SECONDS = 86_400;

/**
 * `--timeout` as milliseconds, or `fallbackSeconds` when it is left out.
 *
 * @throws {ConfigError} unless it is a whole number of seconds from 1 to one day.
 */
export function timeoutMs(
  value: string | undefined,
  fallbackSeconds: number,
): number {
  if (value === undefined) return fallbackSeconds * 1000;
  const seconds = /^[0-9]{1,6}$/.test(value) ? Number(value) : 0;
  if (seconds < 1 || seconds > MAX_TIMEOUT_SECONDS)
    throw new ConfigError(
      `--timeout must be a whole number of seconds from 1 to ${MAX_TIMEOUT_SECONDS}`,
    );
  return seconds * 1000;
}

/** A Tapflow relay the owner granted, the env it runs in, and the token read from the granted variable. */
export interface MobileTarget {
  res: ResolvedTapflow;
  token: string;
}

/**
 * The token of a granted target, read only from the variable the grant names, with `tokenEnvState` on the injected
 * environment; a refusal says why without ever naming the value.
 *
 * @throws {ConfigError} when the variable is unset or unusable.
 */
export function mobileToken(res: ResolvedTapflow, deps: CliDeps): string {
  const state = tokenEnvState(res.tokenEnv, deps.env ?? {});
  if (state.kind === 'unset')
    throw new ConfigError(
      `${res.tokenEnv} is not set. Export your Tapflow token in this shell: the config only names the variable and never holds the token.`,
    );
  if (state.kind === 'invalid')
    throw new ConfigError(
      `${res.tokenEnv} is set but cannot be used as a token: ${state.reason}. Check the value you exported.`,
    );
  return state.value;
}

/**
 * The Tapflow settings of a `mobile` command for the chosen env, checked against the trust store (`resolveTapflow`
 * refuses an env or relay the owner did not grant).
 *
 * @throws {RunError} `env_not_trusted` or `env_not_allowed` from the trust narrowing.
 * @throws {ConfigError} when the config has no `tapflow` block or the build path is refused.
 */
export function mobileSettings(
  cfg: LoadedConfig,
  values: Values,
): ResolvedTapflow {
  return resolveTapflow(cfg, resolveEnv(cfg, values.env).name);
}

/** The settings and the token of a `mobile` command. */
export function mobileTarget(
  cfg: LoadedConfig,
  values: Values,
  deps: CliDeps,
): MobileTarget {
  const res = mobileSettings(cfg, values);
  return { res, token: mobileToken(res, deps) };
}

/**
 * Runs `work` and turns anything that is not an error flowctl raises on purpose into a bounded {@link ConfigError}
 * (exit 2): a Tapflow package error keeps its kind and message, any other error shows only its type and message, and
 * every message has `token` masked, so a stack or a raw value never reaches the terminal.
 */
export async function failClosed<T>(
  token: string,
  what: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (
      e instanceof ConfigError ||
      e instanceof RunError ||
      e instanceof TrustError
    )
      throw e;
    const text =
      e instanceof TapflowUploadError || e instanceof TapflowRunError
        ? `${e.kind}: ${e.message}`
        : describeUnknown(e);
    throw new ConfigError(`${what} failed: ${redact(text, token)}`);
  }
}

/**
 * `id` when it is a plain whole number, which is the only build id `tapflow flow run --build` takes.
 *
 * @throws {ConfigError} for anything else.
 */
export function wholeBuildId(id: string, from: string): string {
  if (!/^[0-9]{1,15}$/.test(id))
    throw new ConfigError(
      `${from} is not a whole number; tapflow flow run needs the numeric build id the relay assigned.`,
    );
  return id;
}
