import {
  isPrivateHost,
  isTokenEnvName,
  parseRelay,
} from '../foundation/index.js';
import { assertCanWrite } from './admin.js';
import {
  hostOf,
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

/** The `tapflow` section of the store, after its owner signature was verified (ADR 0051). */
export interface TrustedTapflow {
  allowedOrigins: string[];
  tokenEnvs: string[];
  allowedEnvs: string[];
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

/**
 * Checks one addition and returns the section it would make, so the CLI can show the old and the new section before
 * the owner confirms. The env must be trusted with class `local` or `shared`, on no production host; the relay must be
 * a bare `ws`, `wss`, `http` or `https` URL on no production host (a check of every production origin and of the hosts
 * of every `production` env, as for `trust add origin`), plain `http` or `ws` only to this machine's network, and not
 * the env's own origin; the token variable must be an exact name that System 1 does not use.
 *
 * @throws {TrustError} `trust_entry_invalid` for each refusal above, for a `ci` store, for a `test` store with a relay
 *   off loopback, or when nothing is new; `trust_tampered` for an entry that is not owner-signed.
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
      `"${add.tokenEnv}" is not an exact environment variable name (letters, digits and _, not starting with a digit).`,
    );
  if (trustedSystem1(store)?.apiKeyEnvs.includes(add.tokenEnv) === true)
    throw invalid(
      `"${add.tokenEnv}" is a System 1 key variable in this store; use another variable for the Tapflow token.`,
    );
  const env = trustedEnv(store, add.env);
  if (env === undefined)
    throw invalid(
      `The env "${add.env}" is not in the trust store; classify it first with: flowctl trust add env ${add.env}`,
    );
  if (
    env.class === 'production' ||
    productionOriginFor(store, env.origin) !== undefined
  )
    throw invalid(
      `The env "${add.env}" is production; Tapflow never runs there.`,
    );
  if (
    productionOriginFor(store, relay.origin) !== undefined ||
    productionHosts(store).includes(hostOf(relay.origin) ?? '')
  )
    throw invalid(
      `${relay.origin} is on a production host (a production origin, or a production env's origin); Tapflow never reaches it.`,
    );
  if (relay.origin === env.origin)
    throw invalid(
      `${relay.origin} is the origin of the env "${add.env}" itself; a relay is a separate service.`,
    );
  if (!relay.secure && !isPrivateHost(relay.hostname))
    throw invalid(
      `${relay.url} is plain http or ws to another network; use wss or https, or a relay on this machine's network.`,
    );
  if (store.isTest && !isLoopback(relay.origin))
    throw invalid(
      `A test store allows only a relay on this machine; ${relay.origin} is refused.`,
    );
  const before = trustedTapflow(store);
  const union = (a: string[] | undefined, b: string): string[] => [
    ...new Set([...(a ?? []), b]),
  ];
  const after: TrustedTapflow = {
    allowedOrigins: union(before?.allowedOrigins, relay.origin),
    tokenEnvs: union(before?.tokenEnvs, add.tokenEnv),
    allowedEnvs: union(before?.allowedEnvs, add.env),
  };
  if (
    before !== undefined &&
    after.allowedOrigins.length === before.allowedOrigins.length &&
    after.tokenEnvs.length === before.tokenEnvs.length &&
    after.allowedEnvs.length === before.allowedEnvs.length
  )
    throw invalid('The store already allows all of this; nothing was changed.');
  return { before, after };
}

/**
 * Adds a relay origin, a token variable name and an env to the store's `tapflow` section
 * (`flowctl trust add tapflow`), signed with the owner key. Existing values are kept.
 *
 * @throws {TrustError} every refusal of {@link planTapflow}; `store_busy`; `trust_tampered` when the key is not the
 *   pinned owner key.
 */
export function addTapflow(
  store: TrustStore,
  key: OwnerKey,
  add: TapflowAddition,
): void {
  const fresh = TrustStore.open(store.dir);
  assertCanWrite(fresh, key);
  const { after } = planTapflow(fresh, add);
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
