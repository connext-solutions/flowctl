import { TrustError } from '../errors.js';
import type { TrustStore } from '../store.js';
import { verifyInstalled, type CiPin } from './verify.js';

const PIN = /^([0-9a-f]{64}):(uid|signed)$/;

/**
 * Parses the per-run pin `--ci-pin <fingerprint>:<uid|signed>` (ADR 0025 Amendment 2026-11-02 section 1).
 *
 * @throws {TrustError} `ci_pin_invalid` for anything else.
 */
export function parseCiPin(text: string): CiPin {
  const m = PIN.exec(text);
  if (m === null)
    throw new TrustError(
      'ci_pin_invalid',
      '--ci-pin must be <64 lowercase hex characters>:<uid|signed>, the owner fingerprint and layout printed by trust export --for-ci.',
    );
  return {
    ownerFingerprint: m[1] ?? '',
    layout: m[2] === 'uid' ? 'uid' : 'signed',
  };
}

/**
 * The per-run pin check of a guarded command (ADR 0025 Amendment 2026-11-02 section 1). A store with a `ci` section
 * needs the pin and repeats the bundle checks 2 to 6 on its directory; a store without one refuses a pin, so a store
 * an attacker made without the section is not accepted. The option only tightens: it selects no store.
 *
 * @throws {TrustError} `ci_pin_invalid`, `ci_pin_missing`, `ci_pin_mismatch`, and the refusals of
 *   {@link verifyInstalled} (`bundle_*`, `ledgers_invalid`, `trust_tampered`).
 */
export function assertCiPin(
  store: TrustStore,
  pin: string | undefined,
  now: Date = new Date(),
): void {
  const ci = store.data.ci;
  if (pin === undefined) {
    if (ci !== undefined)
      throw new TrustError(
        'ci_pin_missing',
        'This trust store was exported for a CI runner; pass --ci-pin <fingerprint>:<layout> from a variable the pull request cannot edit.',
      );
    return;
  }
  const parsed = parseCiPin(pin);
  if (
    ci === undefined ||
    ci.ownerFingerprint !== parsed.ownerFingerprint ||
    ci.layout !== parsed.layout
  )
    throw new TrustError(
      'ci_pin_mismatch',
      'The --ci-pin does not match this trust store: compare the fingerprint and layout with the export output.',
    );
  verifyInstalled(store.dir, { ...parsed, now });
}
