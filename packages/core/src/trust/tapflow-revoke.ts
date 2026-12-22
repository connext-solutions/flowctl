import { parseRelay } from '../foundation/index.js';
import { assertCanWrite } from './admin.js';
import { TrustError } from './errors.js';
import type { OwnerKey } from './owner-key.js';
import { TrustStore } from './store.js';
import { type TrustedTapflow, trustedTapflow } from './tapflow.js';
import { replaceStoreDoc } from './write.js';

/** What one `flowctl trust revoke tapflow` removes: the grants of an env at a relay. */
export interface TapflowRevocation {
  env: string;
  relay: string;
}

const invalid = (message: string): TrustError =>
  new TrustError('trust_entry_invalid', message);

/**
 * Checks one revocation and returns the section it would leave, so the CLI can show it before the owner confirms. Every
 * grant of `env` at the relay's canonical origin is removed, whatever its token variable.
 *
 * @throws {TrustError} `trust_entry_invalid` for a `ci` store, a value that is not a relay, or no such grant;
 *   `trust_tampered` for a section that is not owner-signed.
 */
export function planTapflowRevoke(
  store: TrustStore,
  rev: TapflowRevocation,
): { before: TrustedTapflow; after: TrustedTapflow } {
  if (store.isCi)
    throw invalid(
      'This trust store is marked ci and is read-only; change it on the owner machine and re-provision it.',
    );
  const relay = parseRelay(rev.relay);
  if (relay === undefined)
    throw invalid(
      `"${rev.relay}" is not a relay: type the scheme (ws, wss, http or https), host and optional port only.`,
    );
  const before = trustedTapflow(store) ?? { grants: [] };
  const after = {
    grants: before.grants.filter(
      (g) => !(g.envName === rev.env && g.origin === relay.origin),
    ),
  };
  if (after.grants.length === before.grants.length)
    throw invalid(
      `The store has no Tapflow grant for env "${rev.env}" at ${relay.origin}; nothing was changed.`,
    );
  return { before, after };
}

/**
 * Removes the grants of `rev` (`flowctl trust revoke tapflow`), signed with the owner key. A repo that still names the
 * relay then has Tapflow turned off in that env.
 *
 * @param expected what the owner was shown: the plan of {@link planTapflowRevoke} (`before` and `after`, both bound, so
 *   a grant added while the owner confirmed makes the call refuse), or only the `after` section (then only it is bound).
 *   When the plan made now differs, nothing is written.
 * @throws {TrustError} every refusal of {@link planTapflowRevoke}; `trust_entry_invalid` for a stale or missing
 *   `expected`; `store_busy`; `trust_tampered` when the key is not the pinned owner key.
 */
export function revokeTapflow(
  store: TrustStore,
  key: OwnerKey,
  rev: TapflowRevocation,
  expected: TrustedTapflow | { before: TrustedTapflow; after: TrustedTapflow },
): void {
  if (expected === undefined)
    throw invalid('revokeTapflow needs the plan the owner was shown.');
  const fresh = TrustStore.open(store.dir);
  assertCanWrite(fresh, key);
  const { before, after } = planTapflowRevoke(fresh, rev);
  const shown = 'before' in expected ? expected : { before, after: expected };
  if (
    JSON.stringify(shown.after) !== JSON.stringify(after) ||
    JSON.stringify(shown.before) !== JSON.stringify(before)
  )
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
