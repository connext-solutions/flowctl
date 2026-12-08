import { createHash } from 'node:crypto';
import { z } from 'zod';
import { NAME_PATTERN } from '../../foundation/index.js';
import { canonicalJson } from '../canonical.js';

export const BUNDLE_FILE = 'bundle.json';
export const BUNDLE_SIG = 'bundle.sig';
/** The files of the signed layout, as keys of the manifest's `files` (relative to the bundle directory). */
export const SIGNED_FILES = ['store/trust.json', 'store/trust.log'] as const;

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The CI bundle manifest `bundle.json` (ADR 0025 Amendment 2026-11-02 section 1): canonical JSON, signed as
 * `bundle.sig` by the owner key.
 */
export const ManifestSchema = z
  .object({
    v: z.literal(1),
    bundleId: z.string().uuid(),
    bundleSeq: z.number().int().min(1),
    createdAt: z.string(),
    expires: z.string(),
    layout: z.enum(['uid', 'signed']),
    ownerFingerprint: Hex64,
    ownerPublicKey: z.string(),
    files: z.record(z.string(), Hex64),
    trustLogHead: Hex64,
    runnerRoots: z.record(z.string().regex(NAME_PATTERN), z.string()),
  })
  .strict();

export type Manifest = z.infer<typeof ManifestSchema>;

/** What `trust export --for-ci` and `trust verify-bundle` print, `key=value` per line. */
export type BundleReport = Pick<
  Manifest,
  | 'bundleId'
  | 'bundleSeq'
  | 'layout'
  | 'expires'
  | 'ownerFingerprint'
  | 'trustLogHead'
  | 'files'
  | 'runnerRoots'
>;

/** The report of a manifest, in the order the ADR prints it. */
export const reportOf = (m: Manifest): BundleReport => ({
  bundleId: m.bundleId,
  bundleSeq: m.bundleSeq,
  layout: m.layout,
  expires: m.expires,
  ownerFingerprint: m.ownerFingerprint,
  trustLogHead: m.trustLogHead,
  files: m.files,
  runnerRoots: m.runnerRoots,
});

/** The manifest bytes the signature covers: canonical JSON, no final newline. */
export const manifestText = (m: Manifest): string => canonicalJson(m);

/** Lowercase hex sha256 of `data`. */
export const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');
