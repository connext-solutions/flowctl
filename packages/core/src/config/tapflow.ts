import { lstatSync, realpathSync, type Stats } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { LoadedConfig, TrustView } from '../config.js';
import {
  ConfigError,
  isTokenEnvName,
  parseRelay,
  RunError,
} from '../foundation/index.js';
import { isUnder } from './tapflow-files.js';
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

/**
 * What `narrowTapflow` decided for each block it made: the reason Tapflow is off, if it is, and the config's directory.
 * `resolveTapflow` accepts only a block found here and reads the refusal and the directory from here, never from the
 * config, so a swapped block or a cleared `trustView.tapflowRefused` changes nothing.
 */
const SNAPSHOT = new WeakMap<object, { refused?: string; root: string }>();

const GRANT = 'flowctl trust add tapflow <env> <relay> <TOKEN_ENV>';

/** Freezes `value` and returns it with its own type. */
function frozen<T extends object>(value: T): T {
  Object.freeze(value);
  return value;
}

/**
 * One plain copy of `tf`, reading every property exactly once, so a getter that answers differently the second time
 * cannot make a later check or the sealed block differ from what was checked.
 */
function copyOnce(tf: Tapflow): Tapflow {
  const { relayUrl, tokenEnv, device } = tf;
  const build = tf.build;
  const flows = tf.flows;
  const allowedEnvs = tf.allowedEnvs;
  return {
    relayUrl,
    tokenEnv,
    device,
    allowedEnvs: [...allowedEnvs],
    ...(build === undefined
      ? {}
      : { build: { path: build.path, platform: build.platform } }),
    ...(flows === undefined ? {} : { flows: [...flows] }),
  };
}

function seal(tf: Tapflow, root: string, refused?: string): Tapflow {
  const copy: Tapflow = {
    ...tf,
    allowedEnvs: frozen([...tf.allowedEnvs]),
    ...(tf.build === undefined ? {} : { build: frozen({ ...tf.build }) }),
    ...(tf.flows === undefined ? {} : { flows: frozen([...tf.flows]) }),
  };
  SNAPSHOT.set(copy, { ...(refused === undefined ? {} : { refused }), root });
  return frozen(copy);
}

/**
 * The repo `tapflow` settings inside what the store's `tapflow` grants allow (ADR 0051). A grant is one env, one relay
 * origin and one token variable together. Without a section, or with no grant for the repo's relay and token variable
 * together, or with a relay on a production host or a trusted env's origin, or a token variable that System 1 or a
 * profile also uses, Tapflow is off everywhere and `view.tapflowRefused` says why. Otherwise `allowedEnvs` keeps the
 * envs that have a matching grant, are in the config and are classed `local` or `shared`; each dropped env is a
 * warning. The returned object is a frozen copy: the caller's block is not touched, and the reason and `root` are
 * recorded apart from the config.
 *
 * @throws {TrustError} `trust_tampered` when an entry it reads is not owner-signed.
 */
export function narrowTapflow(
  input: Tapflow,
  classes: ReadonlyMap<string, EnvClass>,
  store: TrustStore,
  view: TrustView,
  warnings: string[],
  root: string,
): Tapflow {
  const tf = copyOnce(input);
  const stored = trustedTapflow(store);
  const relay = parseRelay(tf.relayUrl);
  const refuse = (why: string): Tapflow => {
    view.tapflowRefused = why;
    return seal({ ...tf, allowedEnvs: [] }, root, why);
  };
  if (stored === undefined)
    return refuse(
      `Tapflow is off on this machine; ask the owner to run: ${GRANT}`,
    );
  if (relay === undefined)
    return refuse(`tapflow.relayUrl ${tf.relayUrl} is not a valid relay.`);
  if (!stored.grants.some((g) => g.origin === relay.origin))
    return refuse(
      `tapflow.relayUrl ${relay.origin} is not allowed on this machine; ask the owner to run: ${GRANT}`,
    );
  const relayBad = checkTapflowRelay(store, relay);
  if (relayBad !== undefined) return refuse(`tapflow.relayUrl: ${relayBad}`);
  const paired = stored.grants.filter(
    (g) => g.origin === relay.origin && g.tokenEnv === tf.tokenEnv,
  );
  if (paired.length === 0)
    return refuse(
      `tapflow.tokenEnv ${tf.tokenEnv} is not allowed with the relay ${relay.origin}; ask the owner to run: ${GRANT}`,
    );
  if (!isTokenEnvName(tf.tokenEnv))
    return refuse(
      `tapflow.tokenEnv ${tf.tokenEnv} is not a TAPFLOW_* variable; ask the owner to re-grant it with a dedicated TAPFLOW_* variable: ${GRANT}`,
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
  const none =
    allowedEnvs.length > 0
      ? undefined
      : tf.allowedEnvs.length === 0
        ? 'tapflow.allowedEnvs is empty, so Tapflow is off. List the envs it may run in.'
        : `No env of tapflow.allowedEnvs (${tf.allowedEnvs.join(', ')}) may run Tapflow with this relay and token variable. Allow a local or shared env with: ${GRANT}`;
  if (none !== undefined) view.tapflowRefused = none;
  return seal({ ...tf, allowedEnvs }, root, none);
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
   * `path` is the real path of the file if it exists, otherwise a lexically contained path under the real config
   * directory. The file can appear or change after the check, so the consumer must open it with `O_NOFOLLOW`, `fstat`
   * the descriptor (a regular file, within a size cap, `nlink` of 1) and `realpath` the descriptor again to confirm it
   * is still inside `root` before it reads.
   */
  build?: { path: string; platform: 'ios' | 'android' };
  /**
   * Globs relative to `root`, as written: each ends in `.yaml` or `.yml` and has no dot-leading segment. The consumer
   * must apply the same checks to every expanded match, `realpath` it and refuse one outside `root`.
   */
  flows: string[];
  root: string;
}

/**
 * `path` under `root`: the real path when the file exists, otherwise a lexically contained path under the real root.
 * Each component is walked with `lstat`: a link is followed only while its real path stays inside `root` and holds no
 * dot-leading segment; a dangling link, a link or a directory as the last component, and a file used as a directory are
 * refused. A hard link is not detected.
 *
 * @throws {ConfigError} for each refusal.
 */
/** The real path of the config directory, or a `ConfigError` with a bounded message when it cannot be read. */
function realRootOf(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    throw new ConfigError('tapflow: the config directory cannot be read.');
  }
}

function containedFile(root: string, path: string, key: string): string {
  const refused = (why: string): ConfigError =>
    new ConfigError(`${key} ${path} ${why}; refused.`);
  const realRoot = realRootOf(root);
  const parts = path.split('/').filter((p) => p !== '');
  let cur = realRoot;
  for (const [i, seg] of parts.entries()) {
    const next = join(cur, seg);
    const last = i === parts.length - 1;
    let info: Stats | undefined;
    try {
      info = lstatSync(next, { throwIfNoEntry: false });
    } catch {
      throw refused('goes through a file');
    }
    if (info === undefined) return join(cur, ...parts.slice(i));
    if (info.isSymbolicLink()) {
      if (last) throw refused('is a symbolic link');
      try {
        cur = realpathSync(next);
      } catch {
        throw refused('goes through a dangling link');
      }
      if (!isUnder(realRoot, cur)) throw refused('resolves outside the config');
      if (
        relative(realRoot, cur)
          .split(sep)
          .some((p) => p.startsWith('.'))
      )
        throw refused('goes through a hidden path');
    } else {
      if (last && !info.isFile()) throw refused('is not a regular file');
      if (!last && !info.isDirectory()) throw refused('goes through a file');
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
  const snap = SNAPSHOT.get(tf);
  if (snap === undefined)
    throw new RunError(
      'env_not_trusted',
      'Tapflow needs the effective configuration; this tapflow block was not checked against the trust store.',
    );
  if (snap.refused !== undefined)
    throw new RunError('env_not_trusted', snap.refused);
  const relay = parseRelay(tf.relayUrl);
  if (relay === undefined || !tf.allowedEnvs.includes(env))
    throw new RunError(
      'env_not_allowed',
      `Tapflow is not allowed in env "${env}"; ask the owner to run: ${GRANT}`,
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
            path: containedFile(snap.root, tf.build.path, 'tapflow.build.path'),
            platform: tf.build.platform,
          },
        }),
    flows: [...(tf.flows ?? [])],
    root: realRootOf(snap.root),
  };
}
