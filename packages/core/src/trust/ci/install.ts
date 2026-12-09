import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { TrustError } from '../errors.js';
import { readRegular } from './files.js';
import {
  BUNDLE_FILE,
  BUNDLE_SIG,
  type BundleReport,
  sha256,
} from './manifest.js';
import { verifyBundle, verifyInstalled, type VerifyOptions } from './verify.js';

const COPIES = [
  ['store/trust.json', 'trust.json'],
  ['store/trust.log', 'trust.log'],
  [BUNDLE_FILE, BUNDLE_FILE],
  [BUNDLE_SIG, BUNDLE_SIG],
] as const;

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

function writePrivate(path: string, bytes: Buffer): void {
  const fd = openSync(
    path,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

/**
 * `trust verify-bundle --install` (signed layout; ADR 0025 Amendment 2026-11-02 section 1): verifies the bundle, then
 * builds the store directory `storeDir` (0700, files 0600, an empty `ledgers/` 0700) in a temporary sibling by hashing
 * the bytes it copies from the opened source files and comparing each to the manifest before it renames the
 * directory into place, and repeats the per-run checks on the result.
 *
 * @throws {TrustError} every refusal of {@link verifyBundle}; `store_exists` when `storeDir` exists (an installed
 *   store is never overwritten); `bundle_file_mismatch` when a file changed while it was copied.
 */
export function installBundle(
  bundleDir: string,
  storeDir: string,
  o: VerifyOptions,
): BundleReport {
  const report = verifyBundle(bundleDir, o);
  if (exists(storeDir))
    throw new TrustError(
      'store_exists',
      `A trust store already exists at ${storeDir}; flowctl never overwrites an installed store. Remove it by hand to install another.`,
    );
  mkdirSync(dirname(storeDir), { recursive: true });
  const tmp = `${storeDir}.tmp-${randomBytes(6).toString('hex')}`;
  mkdirSync(tmp, { mode: 0o700 });
  try {
    chmodSync(tmp, 0o700);
    for (const [from, to] of COPIES) {
      const bytes = readRegular(join(bundleDir, from));
      const want = report.files[from];
      if (bytes === undefined || (want !== undefined && sha256(bytes) !== want))
        throw new TrustError(
          'bundle_file_mismatch',
          `${from} changed while it was installed; re-export and re-provision.`,
        );
      writePrivate(join(tmp, to), bytes);
    }
    mkdirSync(join(tmp, 'ledgers'), { mode: 0o700 });
    chmodSync(join(tmp, 'ledgers'), 0o700);
    renameSync(tmp, storeDir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return verifyInstalled(storeDir, o);
}
