import { resolve } from 'node:path';
import type { LoadedConfig, TrustView } from '../config.js';
import { ConfigError, RunError } from '../foundation/index.js';
import {
  type EnvClass,
  productionOriginFor,
  trustedEnv,
  type TrustStore,
} from '../trust/index.js';
import type { Tapflow } from './tapflow-schema.js';

/** Tapflow runs only on envs the store classes `local` or `shared`, never on production (ADR 0051). */
const TAPFLOW_CLASSES: ReadonlySet<EnvClass> = new Set(['local', 'shared']);

/**
 * The origin the trust store compares a relay by: `ws` and `wss` count as `http` and `https`, so one relay is one
 * origin whatever scheme the client opens.
 *
 * @returns the origin, or `undefined` for a value that is not a URL.
 */
export const relayOriginOf = (relayUrl: string): string | undefined => {
  try {
    const u = new URL(relayUrl);
    if (u.protocol === 'ws:') u.protocol = 'http:';
    else if (u.protocol === 'wss:') u.protocol = 'https:';
    return u.origin;
  } catch {
    return undefined;
  }
};

/**
 * The repo `tapflow` settings inside what the store allows (ADR 0051). An env stays in `allowedEnvs` only when the
 * store trusts it with class `local` or `shared`, no production origin covers its host, and its `callOrigins` list the
 * relay origin. Every dropped env is a warning; when none is left, `view.tapflowRefused` says how to grant the relay.
 *
 * @throws {TrustError} `trust_tampered` when an env entry is not owner-signed.
 */
export function narrowTapflow(
  tf: Tapflow,
  classes: ReadonlyMap<string, EnvClass>,
  store: TrustStore,
  view: TrustView,
  warnings: string[],
): Tapflow {
  const relay = relayOriginOf(tf.relayUrl);
  const covered = (name: string): boolean => {
    const c = classes.get(name);
    const env = trustedEnv(store, name);
    return (
      relay !== undefined &&
      c !== undefined &&
      TAPFLOW_CLASSES.has(c) &&
      env?.callOrigins.includes(relay) === true &&
      productionOriginFor(store, relay) === undefined
    );
  };
  const allowedEnvs = tf.allowedEnvs.filter(covered);
  const dropped = tf.allowedEnvs.filter((n) => !allowedEnvs.includes(n));
  if (dropped.length > 0)
    warnings.push(
      `tapflow.allowedEnvs lists ${dropped.join(', ')}, which the trust store does not allow for the relay ${relay ?? tf.relayUrl}; Tapflow stays off there.`,
    );
  if (allowedEnvs.length === 0)
    view.tapflowRefused = `The Tapflow relay ${relay ?? tf.relayUrl} is not a call origin of any env in tapflow.allowedEnvs. Allow it with: flowctl trust add origin <env> call ${relay ?? '<origin>'}`;
  return { ...tf, allowedEnvs };
}

/** The Tapflow settings a run may use: checked against the trust store and ready for the runner. */
export interface ResolvedTapflow {
  env: string;
  relayUrl: string;
  relayOrigin: string;
  /** The NAME of the variable holding the token; the consumer reads its value and never records it. */
  tokenEnv: string;
  device: string;
  build?: { path: string; platform: 'ios' | 'android' };
  /** Globs relative to `root`. */
  flows: string[];
  root: string;
}

/**
 * The Tapflow settings for a run in `env`, from an effective configuration (`effectiveConfig`).
 *
 * @throws {ConfigError} when the config has no `tapflow` block.
 * @throws {RunError} `env_not_trusted` for a config that was not intersected with the trust store, or when the store
 *   does not allow the relay for any env; `env_not_allowed` when `env` is not in the narrowed `tapflow.allowedEnvs`.
 * @see docs/adr/0051-tapflow-mobile-target.md
 */
export function resolveTapflow(
  cfg: LoadedConfig,
  env: string,
): ResolvedTapflow {
  const tf = cfg.tapflow;
  if (tf === undefined)
    throw new ConfigError('flowctl.config.yaml has no tapflow block');
  const view = cfg.trustView;
  if (view === undefined)
    throw new RunError(
      'env_not_trusted',
      'Tapflow needs the effective configuration; the config was not checked against the trust store.',
    );
  if (view.tapflowRefused !== undefined)
    throw new RunError('env_not_trusted', view.tapflowRefused);
  const relayOrigin = relayOriginOf(tf.relayUrl);
  if (!tf.allowedEnvs.includes(env) || relayOrigin === undefined)
    throw new RunError(
      'env_not_allowed',
      `Tapflow is not allowed in env "${env}"; allowed: ${tf.allowedEnvs.join(', ')}. Set tapflow.allowedEnvs and allow the relay with: flowctl trust add origin ${env} call ${relayOrigin ?? '<origin>'}`,
    );
  return {
    env,
    relayUrl: tf.relayUrl,
    relayOrigin,
    tokenEnv: tf.tokenEnv,
    device: tf.device,
    ...(tf.build === undefined
      ? {}
      : {
          build: {
            path: resolve(cfg.root, tf.build.path),
            platform: tf.build.platform,
          },
        }),
    flows: tf.flows ?? [],
    root: cfg.root,
  };
}
