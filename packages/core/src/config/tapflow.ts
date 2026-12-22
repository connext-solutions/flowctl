import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { LoadedConfig, TrustView } from '../config.js';
import { ConfigError, parseRelay, RunError } from '../foundation/index.js';
import {
  type EnvClass,
  hostOf,
  productionHosts,
  productionOriginFor,
  type TrustStore,
  trustedTapflow,
} from '../trust/index.js';
import type { Tapflow } from './tapflow-schema.js';

/** Tapflow runs only on envs the store classes `local` or `shared`, never on production (ADR 0051). */
const TAPFLOW_CLASSES: ReadonlySet<EnvClass> = new Set(['local', 'shared']);

/** The `tapflow` objects `narrowTapflow` made: `resolveTapflow` accepts no other, so a swapped block is refused. */
const NARROWED = new WeakSet<object>();

const GRANT = 'flowctl trust add tapflow <env> <relay> <TOKEN_ENV>';

/**
 * The repo `tapflow` settings inside what the store's `tapflow` section allows (ADR 0051). Without a section, or with a
 * relay outside `allowedOrigins`, a token variable outside `tokenEnvs`, or a relay on a production host, Tapflow is off
 * everywhere and `view.tapflowRefused` says why. Otherwise `allowedEnvs` keeps the envs that are in the section's
 * `allowedEnvs`, exist in the config and are classed `local` or `shared`; each dropped env is a warning.
 *
 * @throws {TrustError} `trust_tampered` when an entry it reads is not owner-signed.
 */
export function narrowTapflow(
  tf: Tapflow,
  classes: ReadonlyMap<string, EnvClass>,
  store: TrustStore,
  view: TrustView,
  warnings: string[],
): Tapflow {
  const stored = trustedTapflow(store);
  const relay = parseRelay(tf.relayUrl);
  const refuse = (why: string): Tapflow => {
    view.tapflowRefused = why;
    const narrowed = { ...tf, allowedEnvs: [] };
    NARROWED.add(narrowed);
    return narrowed;
  };
  if (stored === undefined)
    return refuse(
      `The trust store has no tapflow section, so Tapflow is off. Allow a relay with: ${GRANT}`,
    );
  if (relay === undefined || !stored.allowedOrigins.includes(relay.origin))
    return refuse(
      `tapflow.relayUrl ${relay?.origin ?? tf.relayUrl} is not a relay the trust store allows (${stored.allowedOrigins.join(', ')}). Restore it, or allow it with: ${GRANT}`,
    );
  if (
    productionOriginFor(store, relay.origin) !== undefined ||
    productionHosts(store).includes(hostOf(relay.origin) ?? '')
  )
    return refuse(
      `tapflow.relayUrl ${relay.origin} is on a production host; Tapflow never reaches it.`,
    );
  if (!stored.tokenEnvs.includes(tf.tokenEnv))
    return refuse(
      `tapflow.tokenEnv ${tf.tokenEnv} is not a token variable the trust store allows (${stored.tokenEnvs.join(', ')}). Restore it, or allow it with: ${GRANT}`,
    );
  const allowedEnvs = tf.allowedEnvs.filter((name) => {
    const c = classes.get(name);
    return (
      c !== undefined &&
      TAPFLOW_CLASSES.has(c) &&
      stored.allowedEnvs.includes(name)
    );
  });
  const dropped = tf.allowedEnvs.filter((n) => !allowedEnvs.includes(n));
  if (dropped.length > 0)
    warnings.push(
      `tapflow.allowedEnvs lists ${dropped.join(', ')}, which is not a trusted local or shared env that the trust store allows for Tapflow; Tapflow stays off there.`,
    );
  if (allowedEnvs.length === 0)
    view.tapflowRefused =
      tf.allowedEnvs.length === 0
        ? 'tapflow.allowedEnvs is empty, so Tapflow is off. List the envs it may run in.'
        : `No env of tapflow.allowedEnvs (${tf.allowedEnvs.join(', ')}) may run Tapflow. Allow a local or shared env with: ${GRANT}`;
  const narrowed = { ...tf, allowedEnvs };
  NARROWED.add(narrowed);
  return narrowed;
}

/** The Tapflow settings for a run: checked against the trust store, and the only form a consumer may use. */
export interface ResolvedTapflow {
  env: string;
  /**
   * Canonical `scheme://host[:port]`, lowercase, no path. A consumer must use only this string to reach the relay,
   * and must not follow a redirect to another origin.
   */
  relayUrl: string;
  /** The same relay as an `http` or `https` origin, the form the trust store holds. */
  relayOrigin: string;
  /** The NAME of the variable holding the token; read it with `Object.hasOwn(process.env, name)`, never log it. */
  tokenEnv: string;
  device: string;
  /** `path` is absolute and inside the config's directory, symlinks resolved. */
  build?: { path: string; platform: 'ios' | 'android' };
  /** Globs relative to `root`, without `..`, a leading `-` or an absolute start; `[]` when unset. */
  flows: string[];
  root: string;
}

const under = (root: string, p: string): boolean =>
  p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * `path` resolved under `root`, with the nearest existing ancestor's symlinks followed, so a link that leads out of
 * `root` is refused.
 *
 * @throws {ConfigError} when the real location is outside `root`.
 */
function containedPath(root: string, path: string, key: string): string {
  const full = resolve(root, path);
  const realRoot = realpathSync(root);
  let probe = full;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  const real = realpathSync(probe);
  if (!under(realRoot, real) || !under(resolve(root), full))
    throw new ConfigError(
      `${key} ${path} resolves outside the config's directory; refused.`,
    );
  return full;
}

/**
 * The Tapflow settings for a run in `env`, from an effective configuration (`effectiveConfig`).
 *
 * @throws {ConfigError} when the config has no `tapflow` block, or `tapflow.build.path` leaves the config's directory.
 * @throws {RunError} `env_not_trusted` for a config whose `tapflow` was not narrowed by `effectiveConfig`, or when the
 *   store allows Tapflow nowhere for it; `env_not_allowed` when `env` is not in the narrowed `tapflow.allowedEnvs`.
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
  if (view === undefined || !NARROWED.has(tf))
    throw new RunError(
      'env_not_trusted',
      'Tapflow needs the effective configuration; this tapflow block was not checked against the trust store.',
    );
  if (view.tapflowRefused !== undefined)
    throw new RunError('env_not_trusted', view.tapflowRefused);
  const relay = parseRelay(tf.relayUrl);
  if (relay === undefined || !tf.allowedEnvs.includes(env))
    throw new RunError(
      'env_not_allowed',
      `Tapflow is not allowed in env "${env}"; allowed: ${tf.allowedEnvs.join(', ')}.`,
    );
  return {
    env,
    relayUrl: relay.url,
    relayOrigin: relay.origin,
    tokenEnv: tf.tokenEnv,
    device: tf.device,
    ...(tf.build === undefined
      ? {}
      : {
          build: {
            path: containedPath(cfg.root, tf.build.path, 'tapflow.build.path'),
            platform: tf.build.platform,
          },
        }),
    flows: tf.flows ?? [],
    root: cfg.root,
  };
}
