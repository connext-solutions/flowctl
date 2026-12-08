import dayjs from 'dayjs';
import { join } from 'node:path';
import { canonicalJson } from '../canonical.js';
import { TrustError, type TrustErrorKind } from '../errors.js';
import { lineHash, type LogLine } from '../log.js';
import { verifyLog } from '../log-read.js';
import { resignStore } from '../rotate-sign.js';
import { TrustStoreSchema, type TrustStoreDoc } from '../schema.js';
import {
  bundleMessage,
  fingerprintOf,
  verifyEntry,
  verifyMessage,
} from '../signing.js';
import { checkLedgers, namesIn, readRegular } from './files.js';
import {
  BUNDLE_FILE,
  BUNDLE_SIG,
  type BundleReport,
  type Manifest,
  ManifestSchema,
  reportOf,
  sha256,
  SIGNED_FILES,
} from './manifest.js';

/** What the owner pins outside the repository (organisation variable or image), and the checks' clock. */
export interface CiPin {
  ownerFingerprint: string;
  layout: 'uid' | 'signed';
}

/** The options of {@link verifyBundle}: the pin, an optional lowest bundle number and the clock. */
export interface VerifyOptions extends CiPin {
  minSeq?: number;
  now?: Date;
}

const fail = (
  kind: TrustErrorKind,
  message: string,
  detail?: string,
): TrustError => new TrustError(kind, message, detail);

interface Read {
  manifest: Manifest;
  bytes: Buffer;
  key: Buffer;
  doc: TrustStoreDoc;
}

/** Check 1 and 2: the manifest and signature files parse, and the owner and layout are the pinned ones. */
function readManifest(at: (k: string) => string, dir: string, o: CiPin): Read {
  const bytes = readRegular(join(dir, BUNDLE_FILE));
  const sig = readRegular(join(dir, BUNDLE_SIG));
  const text = bytes?.toString('utf8') ?? '';
  let parsed: ReturnType<typeof ManifestSchema.safeParse> | undefined;
  try {
    parsed = ManifestSchema.safeParse(JSON.parse(text));
  } catch {
    parsed = undefined;
  }
  if (
    bytes === undefined ||
    sig === undefined ||
    !parsed?.success ||
    canonicalJson(parsed.data) !== text
  )
    throw fail(
      'bundle_unsigned',
      `${dir} has no readable bundle.json and bundle.sig; re-export and re-provision.`,
    );
  const manifest = parsed.data;
  const docBytes = readRegular(at('store/trust.json'));
  const doc = TrustStoreSchema.safeParse(
    (() => {
      try {
        return JSON.parse(docBytes?.toString('utf8') ?? '');
      } catch {
        return undefined;
      }
    })(),
  );
  if (!doc.success || doc.data.ci === undefined)
    throw fail(
      'bundle_file_mismatch',
      `${at('store/trust.json')} is not the store of a bundle.`,
    );
  const key = Buffer.from(manifest.ownerPublicKey, 'base64');
  if (
    key.length !== 32 ||
    fingerprintOf(key) !== manifest.ownerFingerprint ||
    manifest.ownerFingerprint !== o.ownerFingerprint ||
    doc.data.ci.ownerFingerprint !== o.ownerFingerprint
  )
    throw fail(
      'bundle_fingerprint_mismatch',
      'The bundle names another owner key than the pinned fingerprint.',
    );
  if (
    manifest.layout !== o.layout ||
    doc.data.ci.layout !== o.layout ||
    o.layout !== 'signed'
  )
    throw fail(
      'bundle_layout_mismatch',
      `The bundle layout is ${manifest.layout}, the pinned one is ${o.layout}; only the signed layout is supported.`,
    );
  if (!verifyMessage(key, bundleMessage(bytes), sig.toString('utf8').trim()))
    throw fail(
      'bundle_signature_invalid',
      'bundle.sig is not the owner signature of bundle.json.',
    );
  return { manifest, bytes, key, doc: doc.data };
}

/** Check 4: the files and their hashes, nothing else in the directory, and a log chain that ends at `trustLogHead`. */
function checkFiles(
  at: (k: string) => string,
  dir: string,
  form: 'bundle' | 'installed',
  r: Read,
): void {
  const mismatch = (why: string): TrustError =>
    fail(
      'bundle_file_mismatch',
      `${dir}: ${why}; re-export and re-provision, do not edit a bundle.`,
    );
  const m = r.manifest;
  if (
    canonicalJson(Object.keys(m.files).sort()) !==
    canonicalJson([...SIGNED_FILES])
  )
    throw mismatch('the manifest lists other files than the signed layout');
  const topWant =
    form === 'bundle'
      ? [BUNDLE_FILE, BUNDLE_SIG, 'store']
      : [BUNDLE_FILE, BUNDLE_SIG, 'ledgers', 'trust.json', 'trust.log'];
  const storeWant = ['ledgers', 'trust.json', 'trust.log'];
  if (
    canonicalJson(namesIn(dir)) !== canonicalJson(topWant.sort()) ||
    (form === 'bundle' &&
      canonicalJson(namesIn(join(dir, 'store'))) !== canonicalJson(storeWant))
  )
    throw mismatch('it holds files the layout does not name');
  const contents: Record<string, Buffer> = {};
  for (const [name, hash] of Object.entries(m.files)) {
    const bytes = readRegular(at(name));
    if (bytes === undefined || sha256(bytes) !== hash)
      throw mismatch(`${name} differs from the manifest`);
    contents[name] = bytes;
  }
  let log: LogLine[];
  try {
    log = verifyLog(
      (contents['store/trust.log'] ?? Buffer.alloc(0)).toString('utf8'),
      {
        publicKey: r.key,
        fingerprint: m.ownerFingerprint,
      },
    );
  } catch {
    throw mismatch('trust.log is not a valid chain');
  }
  const last = log.at(-1);
  if (last === undefined || lineHash(last) !== m.trustLogHead)
    throw mismatch('trust.log does not end at the manifest head');
  if (
    r.doc.ci?.bundleId !== m.bundleId ||
    r.doc.ci.bundleSeq !== m.bundleSeq ||
    r.doc.ci.expires !== m.expires
  )
    throw mismatch('trust.json names another bundle than the manifest');
  checkLedgers(
    form === 'bundle' ? join(dir, 'store', 'ledgers') : join(dir, 'ledgers'),
    form,
  );
}

/** Check 6: every signed entry and the `ci` section verify under the manifest's owner key. */
function checkEntries(r: Read): void {
  const { sig, ...value } = r.doc.ci ?? { sig: '' };
  const tampered = (): TrustError =>
    fail(
      'trust_tampered',
      'A signed entry of the bundle is not signed by the owner key.',
      'bad_signature',
    );
  if (!verifyEntry(r.key, { id: 'ci', kind: 'ci', value }, sig))
    throw tampered();
  try {
    resignStore({
      data: r.doc,
      assertSigned: (entry, signature) => {
        if (!verifyEntry(r.key, entry, signature)) throw tampered();
      },
    });
  } catch (e) {
    if (e instanceof TrustError && e.kind === 'rotate_unverified')
      throw tampered();
    throw e;
  }
}

function check(
  dir: string,
  o: VerifyOptions,
  form: 'bundle' | 'installed',
): BundleReport {
  const at = (k: string): string =>
    form === 'bundle' ? join(dir, k) : join(dir, k.replace(/^store\//, ''));
  const r = readManifest(at, dir, o);
  checkFiles(at, dir, form, r);
  if (!dayjs(o.now ?? new Date()).isBefore(dayjs(r.manifest.expires)))
    throw fail(
      'bundle_expired',
      `The bundle expired at ${r.manifest.expires}; export a new one.`,
    );
  if (o.minSeq !== undefined && r.manifest.bundleSeq < o.minSeq)
    throw fail(
      'bundle_seq_below_min',
      `The bundle is number ${r.manifest.bundleSeq}, below the required ${o.minSeq}; export a new one.`,
    );
  checkEntries(r);
  return reportOf(r.manifest);
}

/**
 * `flowctl trust verify-bundle` (ADR 0025 Amendment 2026-11-02 section 1): checks 1 to 6 on a bundle directory, or on
 * an installed store (a directory with no `store/` inside, whose `files` keys are read in the installed layout).
 * It writes nothing.
 *
 * @throws {TrustError} `bundle_unsigned`, `bundle_fingerprint_mismatch`, `bundle_layout_mismatch`,
 *   `bundle_signature_invalid`, `bundle_file_mismatch`, `ledgers_invalid`, `bundle_expired`, `bundle_seq_below_min`,
 *   `trust_tampered`, in that order of checks.
 */
export const verifyBundle = (dir: string, o: VerifyOptions): BundleReport =>
  check(
    dir,
    o,
    namesIn(join(dir, 'store')) === undefined ? 'installed' : 'bundle',
  );

/**
 * The per-run repetition of checks 2 to 6 on an installed store `dir`: its `ledgers/` is only checked to be a private
 * directory of this user, so the ledgers a first run wrote do not fail the second.
 *
 * @throws {TrustError} as {@link verifyBundle}.
 */
export const verifyInstalled = (dir: string, o: VerifyOptions): BundleReport =>
  check(dir, o, 'installed');
