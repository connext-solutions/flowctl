import {
  mkdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { join } from 'node:path';
import { assertCanWrite } from '../admin.js';
import { TrustError } from '../errors.js';
import { docDigest, exportLine, lineHash } from '../log.js';
import type { OwnerKey } from '../owner-key.js';
import type { TrustStoreDoc } from '../schema.js';
import { TrustStore } from '../store.js';
import { lock, logText, normalize, serialize } from '../store-fs.js';
import { commit } from '../write.js';
import { buildCiDoc } from './doc.js';
import {
  BUNDLE_FILE,
  BUNDLE_SIG,
  type BundleReport,
  type Manifest,
  manifestText,
  reportOf,
  sha256,
} from './manifest.js';
import type { ExportPlan } from './plan.js';

const busy = (dir: string): TrustError =>
  new TrustError(
    'store_busy',
    `The trust store in ${dir} changed after the export was planned; nothing was written. Run the command again.`,
  );

/** Writes the bundle into a temporary sibling of `plan.dir`, then renames it into place; nothing in it is secret. */
function writeBundle(
  plan: ExportPlan,
  key: OwnerKey,
  manifest: Manifest,
  texts: { json: string; log: string },
): void {
  const tmp = `${plan.dir}.tmp-${sha256(plan.bundleId).slice(0, 12)}`;
  const put = (rel: string, text: string): void => {
    writeFileSync(join(tmp, rel), text, { mode: 0o644, flag: 'wx' });
  };
  try {
    mkdirSync(join(tmp, 'store', 'ledgers'), { recursive: true, mode: 0o755 });
    chmodSync(tmp, 0o755);
    chmodSync(join(tmp, 'store'), 0o755);
    chmodSync(join(tmp, 'store', 'ledgers'), 0o700);
    put('store/trust.json', texts.json);
    put('store/trust.log', texts.log);
    const text = manifestText(manifest);
    put(BUNDLE_FILE, text);
    put(BUNDLE_SIG, `${key.signBundle(Buffer.from(text))}\n`);
    try {
      rmdirSync(plan.dir);
    } catch {
      mkdirSync(plan.dir, { recursive: false, mode: 0o755 });
      rmdirSync(plan.dir);
    }
    renameSync(tmp, plan.dir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/**
 * `trust export --for-ci` after the owner confirmed (ADR 0025 Amendment 2026-11-02 section 1): under the store lock it
 * builds the bundle's `trust.json` and `trust.log` (the source log plus one owner-signed `export` line), writes the
 * bundle directory, and only then records the export in the source (`exportSeq`, the `export` line, the anchor, in one
 * commit). A crash before that commit leaves an unlogged bundle and burns no number.
 *
 * @param plan from `planExport` for this store; the store must not have changed since.
 * @throws {TrustError} `store_busy` when the store changed since the plan or another command holds the lock;
 *   `trust_entry_invalid` for a `ci` store; `trust_tampered` (`owner_key_mismatch`) for another key; whatever
 *   the store read refuses.
 */
export function exportForCi(
  store: TrustStore,
  key: OwnerKey,
  plan: ExportPlan,
): BundleReport {
  const release = lock(store.dir);
  try {
    const now = TrustStore.open(store.dir);
    assertCanWrite(now, key);
    const seq = (now.data.exportSeq?.value ?? 0) + 1;
    if (now.data.head !== plan.head || seq !== plan.bundleSeq)
      throw busy(store.dir);
    const last = now.log.at(-1);
    if (last === undefined)
      throw new TrustError(
        'trust_tampered',
        'trust.log is empty.',
        'log_chain',
      );
    const source: TrustStoreDoc = {
      ...now.data,
      exportSeq: {
        value: seq,
        sig: key.signEntry({ id: 'exportSeq', kind: 'exportSeq', value: seq }),
      },
    };
    const ciDoc = normalize(buildCiDoc(now.data, key, plan));
    const line = exportLine(key, last, {
      bundleId: plan.bundleId,
      bundleSeq: seq,
      docSha256: docDigest(normalize({ ...source, anchor: now.data.anchor })),
      ciDocSha256: docDigest(ciDoc),
    });
    const texts = {
      json: serialize(ciDoc, lineHash(line)),
      log: logText([...now.log, line]),
    };
    const manifest: Manifest = {
      v: 1,
      bundleId: plan.bundleId,
      bundleSeq: seq,
      createdAt: plan.createdAt,
      expires: plan.expires,
      layout: plan.layout,
      ownerFingerprint: key.fingerprint,
      ownerPublicKey: key.publicKey.toString('base64'),
      files: {
        'store/trust.json': sha256(texts.json),
        'store/trust.log': sha256(texts.log),
      },
      trustLogHead: lineHash(line),
      runnerRoots: plan.runnerRoots,
    };
    writeBundle(plan, key, manifest, texts);
    commit(store.dir, now, source, line);
    return reportOf(manifest);
  } finally {
    release();
  }
}
