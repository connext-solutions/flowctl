import { TrustError } from '../errors.js';
import type { LogLine } from '../log.js';
import type { StoreAnchor } from '../anchor.js';
import type { TrustStoreDoc } from '../schema.js';
import { verifyEntry } from '../signing.js';

const bad = (why: string): TrustError =>
  new TrustError(
    'trust_tampered',
    `The CI store is not what its export wrote: ${why}. Re-provision it from a new bundle.`,
    'bad_ci',
  );

/**
 * The read checks that replace the anchor for a store exported for a runner (ADR 0025 Amendment 2026-11-02 sections 1
 * and 7): the `ci` section is owner-signed, the document is marked `ci` and holds no anchor or `exportSeq`, and the log
 * ends with the owner-signed `export` line of the very bundle the section names.
 *
 * @returns `undefined`: a CI store has no anchor, its second head is `trustLogHead` in the signed manifest.
 * @throws {TrustError} `trust_tampered` with detail `bad_signature` for a `ci` section the owner did not sign, or
 *   `bad_ci` for any other mismatch.
 */
export function checkCiDoc(
  doc: TrustStoreDoc,
  key: Buffer | undefined,
  log: readonly LogLine[],
  pending: 0 | 1,
): StoreAnchor | undefined {
  const ci = doc.ci;
  if (ci === undefined || key === undefined)
    throw bad('no owner key or ci section');
  const { sig, ...value } = ci;
  if (!verifyEntry(key, { id: 'ci', kind: 'ci', value }, sig))
    throw new TrustError(
      'trust_tampered',
      'The ci section of the trust store is not signed by the owner key.',
      'bad_signature',
    );
  if (
    !doc.markers.includes('ci') ||
    doc.anchor !== undefined ||
    doc.exportSeq !== undefined ||
    ci.ownerFingerprint !== doc.ownerFingerprint
  )
    throw bad(
      'the markers, the anchor or the owner fingerprint do not fit a CI store',
    );
  const last = log.at(-1);
  if (
    last?.kind !== 'export' ||
    pending !== 0 ||
    last.body.bundleId !== ci.bundleId ||
    last.body.bundleSeq !== ci.bundleSeq
  )
    throw bad('its log does not end with the export of its bundle');
  return undefined;
}
