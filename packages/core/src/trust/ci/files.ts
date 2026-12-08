import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { TrustError } from '../errors.js';

/**
 * Reads a regular file opened `O_NOFOLLOW`, `fstat`ed on the descriptor (no symlink, link count 1) and read from that
 * descriptor, as the bundle checks require (ADR 0025 Amendment 2026-11-02 section 1).
 *
 * @returns the bytes, or `undefined` when the file is missing, not regular, linked or unreadable.
 */
export function readRegular(path: string): Buffer | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return undefined;
    return readFileSync(fd);
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** The sorted names in `dir`, or `undefined` when it is not a plain directory. */
export function namesIn(dir: string): string[] | undefined {
  try {
    if (!lstatSync(dir).isDirectory()) return undefined;
    return readdirSync(dir).sort();
  } catch {
    return undefined;
  }
}

/**
 * Checks `ledgers/` of a bundle (it must be an empty directory, `not_empty` otherwise) or of an installed store (a
 * real directory owned by the effective user with mode 0700; its contents are the job's own). ADR 0025 Amendment
 * 2026-11-02 sections 1 and 4.
 *
 * @throws {TrustError} `ledgers_invalid` with detail `not_directory`, `not_empty`, `owner` or `mode`.
 */
export function checkLedgers(path: string, form: 'bundle' | 'installed'): void {
  const fail = (detail: string, why: string): TrustError =>
    new TrustError('ledgers_invalid', `${path} ${why}.`, detail);
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw fail('not_directory', 'is missing');
  }
  if (!st.isDirectory()) throw fail('not_directory', 'is not a directory');
  if (form === 'bundle') {
    if ((namesIn(path) ?? ['?']).length > 0)
      throw fail('not_empty', 'must be empty in a bundle');
    return;
  }
  if (st.uid !== process.geteuid?.())
    throw fail('owner', 'is not owned by the user running flowctl');
  if ((st.mode & 0o777) !== 0o700) throw fail('mode', 'must have mode 0700');
}
