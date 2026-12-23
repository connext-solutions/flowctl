import {
  originKey,
  isPrivateHost,
  isTokenEnvName,
  type ParsedRelay,
  parseRelay,
} from '../foundation/index.js';
import { assertCanWrite } from './admin.js';
import { trustedProfile } from './env-vars.js';
import {
  isLoopback,
  productionHosts,
  productionOriginFor,
  trustedEnv,
} from './envs.js';
import { TrustError } from './errors.js';
import type { OwnerKey } from './owner-key.js';
import { TrustStore } from './store.js';
import { trustedSystem1 } from './system1.js';
import { replaceStoreDoc } from './write.js';

/** One grant: Tapflow may run in the env `envName`, reach the relay at `origin` and send the token held in `tokenEnv`. */
export interface TapflowGrant {
  envName: string;
  origin: string;
  tokenEnv: string;
}

/** The `tapflow` section of the store, after its owner signature was verified (ADR 0051). */
export interface TrustedTapflow {
  grants: TapflowGrant[];
}

/** What one `flowctl trust add tapflow` adds: an env, a relay URL and the variable name of its token. */
export interface TapflowAddition {
  env: string;
  relay: string;
  tokenEnv: string;
}

const invalid = (message: string): TrustError =>
  new TrustError('trust_entry_invalid', message);

/**
 * The store's `tapflow` section, verified against the owner key on this read.
 *
 * @returns the section, or `undefined` when the owner has not recorded one (Tapflow is then off everywhere).
 * @throws {TrustError} `trust_tampered` when it is not owner-signed.
 */
export function trustedTapflow(store: TrustStore): TrustedTapflow | undefined {
  const s = store.data.tapflow;
  if (s === undefined) return undefined;
  const { sig, ...value } = s;
  store.assertSigned({ id: 'tapflow', kind: 'tapflow', value }, sig);
  return value;
}

/** True when a Tapflow grant of the store uses the variable `name`, compared without case. */
export const isTapflowToken = (store: TrustStore, name: string): boolean =>
  trustedTapflow(store)?.grants.some(
    (g) => g.tokenEnv.toUpperCase() === name.toUpperCase(),
  ) === true;

/**
 * Why the variable `name` may not carry a Tapflow token: a System 1 key variable or a profile secret or username
 * variable of the same store has it (compared without case), so one variable never serves two purposes.
 *
 * @returns the reason, or `undefined` when the name is free.
 * @throws {TrustError} `trust_tampered` when an entry it reads is not owner-signed.
 */
export function tapflowTokenConflict(
  store: TrustStore,
  name: string,
): string | undefined {
  const wanted = name.toUpperCase();
  if (
    trustedSystem1(store)?.apiKeyEnvs.some(
      (v) => v.toUpperCase() === wanted,
    ) === true
  )
    return `"${name}" is a System 1 key variable in this store; use another variable for the Tapflow token.`;
  for (const profile of Object.keys(store.data.profiles))
    if (
      trustedProfile(store, profile)?.envVars.some(
        (v) => v.name.toUpperCase() === wanted,
      ) === true
    )
      return `"${name}" is allowed for profile "${profile}" in this store; use another variable for the Tapflow token.`;
  return undefined;
}

const canonicalHost = (host: string): string =>
  parseRelay(`https://${host}`)?.hostname ?? host;

/**
 * Why `relay` may not be a Tapflow relay for any grant: its host is a production host (a production origin, or a
 * production env and its origins), or its origin is the origin, a visit origin or a call origin of a trusted env. IPv4 addresses written as IPv6 literals
 * are compared as dotted decimal.
 *
 * @returns the reason, or `undefined`.
 * @throws {TrustError} `trust_tampered` when an entry it reads is not owner-signed.
 */
export function checkTapflowRelay(
  store: TrustStore,
  relay: ParsedRelay,
): string | undefined {
  if (
    productionOriginFor(store, relay.origin) !== undefined ||
    productionHosts(store).some((h) => canonicalHost(h) === relay.hostname)
  )
    return `${relay.origin} is on a production host (a production origin, or a production env's origin); Tapflow never reaches it.`;
  for (const name of Object.keys(store.data.envs)) {
    const env = trustedEnv(store, name);
    if (env === undefined) continue;
    if (originKey(env.origin) === originKey(relay.origin))
      return `${relay.origin} is the origin of the env "${name}"; a relay is a separate service.`;
    if (
      [...env.visitOrigins, ...env.callOrigins].some(
        (o) => originKey(o) === originKey(relay.origin),
      )
    )
      return `${relay.origin} is a visit or call origin of the env "${name}"; a relay is a separate service.`;
  }
  const s1 = trustedSystem1(store);
  const hostPort = (h: string): string => {
    const r = originKey(`http://${h}`).replace(/^https?:\/\//, '');
    return /:\d+$/.test(r) ? r : `${r}:80`;
  };
  const relayHost = hostPort(
    `${relay.hostname}:${new URL(relay.origin).port || (relay.secure ? '443' : '80')}`,
  );
  if (s1?.allowedHosts.some((h) => hostPort(h) === relayHost) === true)
    return `${relay.origin} is a System 1 host in this store; a relay is a separate service.`;
  for (const name of Object.keys(store.data.profiles))
    if (
      trustedProfile(store, name)?.loginOrigins.some(
        (o) => originKey(o) === originKey(relay.origin),
      ) === true
    )
      return `${relay.origin} is a profile login origin in this store; a relay is a separate service.`;
  return undefined;
}

/**
 * Checks one addition and returns the section it would make, so the CLI can show the old and the new section before
 * the owner confirms. The env must be trusted with class `local` or `shared`, on no production host; the relay must be
 * a bare `ws`, `wss`, `http` or `https` URL that passes {@link checkTapflowRelay}, plain `http` or `ws` only to this
 * machine's network; the token variable must be a `TAPFLOW_*` name that {@link tapflowTokenConflict} accepts.
 *
 * @throws {TrustError} `trust_entry_invalid` for each refusal above, for a `ci` store, for a `test` store with a relay
 *   off loopback, or when the same grant is already there; `trust_tampered` for an entry that is not owner-signed.
 */
export function planTapflow(
  store: TrustStore,
  add: TapflowAddition,
): { before: TrustedTapflow | undefined; after: TrustedTapflow } {
  if (store.isCi)
    throw invalid(
      'This trust store is marked ci and is read-only; change it on the owner machine and re-provision it.',
    );
  const relay = parseRelay(add.relay);
  if (relay === undefined)
    throw invalid(
      `"${add.relay}" is not a relay: type the scheme (ws, wss, http or https), host and optional port only, e.g. http://192.168.1.20:4000.`,
    );
  if (!isTokenEnvName(add.tokenEnv))
    throw invalid(
      `"${add.tokenEnv}" is not a Tapflow token variable: use a dedicated name that starts with TAPFLOW_ and holds upper-case letters, digits and _ (for example TAPFLOW_TOKEN). A variable another service uses is never allowed.`,
    );
  const taken = tapflowTokenConflict(store, add.tokenEnv);
  if (taken !== undefined) throw invalid(taken);
  const env = trustedEnv(store, add.env);
  if (env === undefined)
    throw invalid(
      `The env "${add.env}" is not in the trust store; classify it first with: flowctl trust add env ${add.env}`,
    );
  if (
    (env.class !== 'local' && env.class !== 'shared') ||
    productionOriginFor(store, env.origin) !== undefined
  )
    throw invalid(
      `The env "${add.env}" is classed ${env.class}; Tapflow runs only in a local or shared env.`,
    );
  const bad = checkTapflowRelay(store, relay);
  if (bad !== undefined) throw invalid(bad);
  if (!relay.secure && !isPrivateHost(relay.hostname))
    throw invalid(
      `${relay.url} is plain http or ws to another network; use wss or https, or a relay on this machine's network.`,
    );
  if (store.isTest && !isLoopback(relay.origin))
    throw invalid(
      `A test store allows only a relay on this machine; ${relay.origin} is refused.`,
    );
  const before = trustedTapflow(store);
  const grant: TapflowGrant = {
    envName: add.env,
    origin: relay.origin,
    tokenEnv: add.tokenEnv,
  };
  if (
    before?.grants.some(
      (g) =>
        g.envName === grant.envName &&
        g.origin === grant.origin &&
        g.tokenEnv === grant.tokenEnv,
    ) === true
  )
    throw invalid('The store already allows all of this; nothing was changed.');
  return { before, after: { grants: [...(before?.grants ?? []), grant] } };
}

/**
 * Adds one grant to the store's `tapflow` section (`flowctl trust add tapflow`), signed with the owner key. Existing
 * grants are kept.
 *
 * @param expected the section the owner was shown (`planTapflow`'s `after`); when the plan made now differs (the store
 *   changed while the owner confirmed), nothing is written.
 * @throws {TrustError} every refusal of {@link planTapflow}; `trust_entry_invalid` when `expected` is stale;
 *   `store_busy`; `trust_tampered` when the key is not the pinned owner key.
 */
export function addTapflow(
  store: TrustStore,
  key: OwnerKey,
  add: TapflowAddition,
  expected: TrustedTapflow,
): void {
  if (expected === undefined)
    throw invalid('addTapflow needs the plan the owner was shown.');
  const fresh = TrustStore.open(store.dir);
  assertCanWrite(fresh, key);
  const { after } = planTapflow(fresh, add);
  if (JSON.stringify(expected) !== JSON.stringify(after))
    throw invalid(
      'The trust store changed while you were confirming; nothing was written. Run the command again.',
    );
  replaceStoreDoc(
    fresh.dir,
    {
      ...fresh.data,
      tapflow: {
        ...after,
        sig: key.signEntry({ id: 'tapflow', kind: 'tapflow', value: after }),
      },
    },
    key,
  );
}
