import { lstatSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { LoadedConfig, TrustView } from '../config.js';
import { ConfigError, parseRelay, RunError } from '../foundation/index.js';
import {
  checkTapflowRelay,
  type EnvClass,
  tapflowTokenConflict,
  type TrustStore,
  trustedTapflow,
} from '../trust/index.js';
import type { Tapflow } from './tapflow-schema.js';

/** Tapflow runs only on envs the store classes `local` or `shared`, never on production (ADR 0051). */
const TAPFLOW_CLASSES: ReadonlySet<EnvClass> = new Set(['local', 'shared']);

/** The `tapflow` objects `narrowTapflow` made: `resolveTapflow` accepts no other, so a swapped block is refused. */
const NARROWED = new WeakSet<object>();

const GRANT = 'flowctl trust add tapflow <env> <relay> <TOKEN_ENV>';

function seal(tf: Tapflow): Tapflow {
  Object.freeze(tf.allowedEnvs);
  if (tf.build !== undefined) Object.freeze(tf.build);
  if (tf.flows !== undefined) Object.freeze(tf.flows);
  NARROWED.add(tf);
  return Object.freeze(tf);
}

/**
 * The repo `tapflow` settings inside what the store's `tapflow` grants allow (ADR 0051). A grant is one env, one relay
 * origin and one token variable together. Without a section, or with no grant for the repo's relay and token variable
 * together, or with a relay on a production host or a trusted env's origin, or a token variable that System 1 or a
 * profile also uses, Tapflow is off everywhere and `view.tapflowRefused` says why. Otherwise `allowedEnvs` keeps the
 * envs that have a matching grant, are in the config and are classed `local` or `shared`; each dropped env is a
 * warning. The returned object is frozen.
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
    return seal({ ...tf, allowedEnvs: [] });
  };
  if (stored === undefined)
    return refuse(
      `The trust store has no tapflow section, so Tapflow is off. Allow a relay with: ${GRANT}`,
    );
  if (relay === undefined)
    return refuse(`tapflow.relayUrl ${tf.relayUrl} is not a valid relay.`);
  const origins = [...new Set(stored.grants.map((g) => g.origin))];
  if (!origins.includes(relay.origin))
    return refuse(
      `tapflow.relayUrl ${relay.origin} is not a relay the trust store allows (${origins.join(', ')}). Restore it, or allow it with: ${GRANT}`,
    );
  const relayBad = checkTapflowRelay(store, relay);
  if (relayBad !== undefined) return refuse(`tapflow.relayUrl: ${relayBad}`);
  const paired = stored.grants.filter(
    (g) => g.origin === relay.origin && g.tokenEnv === tf.tokenEnv,
  );
  if (paired.length === 0)
    return refuse(
      `tapflow.tokenEnv ${tf.tokenEnv} is not a token variable the trust store allows with the relay ${relay.origin}. Restore it, or allow it with: ${GRANT}`,
    );
  const conflict = tapflowTokenConflict(store, tf.tokenEnv);
  if (conflict !== undefined) return refuse(`tapflow.tokenEnv: ${conflict}`);
  const allowedEnvs = tf.allowedEnvs.filter((name) => {
    const c = classes.get(name);
    return (
      c !== undefined &&
      TAPFLOW_CLASSES.has(c) &&
      paired.some((g) => g.envName === name)
    );
  });
  const dropped = tf.allowedEnvs.filter((n) => !allowedEnvs.includes(n));
  if (dropped.length > 0)
    warnings.push(
      `tapflow.allowedEnvs lists ${dropped.join(', ')}, which is not a trusted local or shared env with a Tapflow grant for this relay and token variable; Tapflow stays off there.`,
    );
  if (allowedEnvs.length === 0)
    view.tapflowRefused =
      tf.allowedEnvs.length === 0
        ? 'tapflow.allowedEnvs is empty, so Tapflow is off. List the envs it may run in.'
        : `No env of tapflow.allowedEnvs (${tf.allowedEnvs.join(', ')}) may run Tapflow with this relay and token variable. Allow a local or shared env with: ${GRANT}`;
  return seal({ ...tf, allowedEnvs });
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
  /** The NAME of the variable holding the token; read it with `readTokenEnv(name, process.env)`, never log it. */
  tokenEnv: string;
  device: string;
  /**
   * `path` is the real path of a regular file inside the config's directory at the time of the check: no symlink
   * leads out, and the file is not itself a link. The file can change after the check, so the consumer must open it
   * with `O_NOFOLLOW`, then `fstat` the descriptor to confirm a regular file before it reads.
   */
  build?: { path: string; platform: 'ios' | 'android' };
  /**
   * Globs relative to `root`, as written. The consumer must `realpath` every expanded match and refuse one outside
   * `root`.
   */
  flows: string[];
  root: string;
}

const under = (root: string, p: string): boolean =>
  p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * `path` under `root` as a real path, walking each component with `lstat`: a link is followed only when it stays inside
 * `root`, a dangling link is refused, the last component must not be a link and, once it exists, must be a regular file.
 *
 * @throws {ConfigError} for each refusal.
 */
function containedFile(root: string, path: string, key: string): string {
  const refused = (why: string): ConfigError =>
    new ConfigError(`${key} ${path} ${why}; refused.`);
  const realRoot = realpathSync(root);
  const parts = path.split('/').filter((p) => p !== '');
  let cur = realRoot;
  for (const [i, seg] of parts.entries()) {
    const next = join(cur, seg);
    const last = i === parts.length - 1;
    const info = lstatSync(next, { throwIfNoEntry: false });
    if (info === undefined) return join(cur, ...parts.slice(i));
    if (info.isSymbolicLink()) {
      if (last) throw refused('is a symbolic link');
      try {
        cur = realpathSync(next);
      } catch {
        throw refused('goes through a dangling link');
      }
      if (!under(realRoot, cur)) throw refused('resolves outside the config');
    } else {
      if (last && !info.isFile()) throw refused('is not a regular file');
      cur = next;
    }
  }
  if (cur === realRoot) throw refused('is the config directory');
  return cur;
}

/**
 * The Tapflow settings for a run in `env`, from an effective configuration (`effectiveConfig`). Values come from the
 * frozen block `narrowTapflow` made, so nothing changed afterwards can reach them.
 *
 * @throws {ConfigError} when the config has no `tapflow` block, or `tapflow.build.path` leaves the config's directory,
 *   goes through a dangling link, is a link, or is not a regular file.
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
            path: containedFile(cfg.root, tf.build.path, 'tapflow.build.path'),
            platform: tf.build.platform,
          },
        }),
    flows: [...(tf.flows ?? [])],
    root: cfg.root,
  };
}
