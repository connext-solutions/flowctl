import { userInfo } from 'node:os';
import { posix } from 'node:path';
import { TrustError } from '../errors.js';

const CREDENTIAL_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker']);
const FORBIDDEN = /[*?[\]{}$~\\'"`\s=]/;

const invalid = (path: string, why: string): TrustError =>
  new TrustError(
    'runner_root_invalid',
    `The runner path "${path}" is refused: ${why}.`,
  );

/**
 * Splits one `--runner-root <source project root>=<runner path>`.
 *
 * @throws {TrustError} `runner_root_invalid` when there is no `=`.
 */
export function splitRunnerRoot(text: string): {
  source: string;
  runner: string;
} {
  const at = text.indexOf('=');
  if (at <= 0)
    throw invalid(text, 'the form is <source project root>=<runner path>');
  return { source: text.slice(0, at), runner: text.slice(at + 1) };
}

/**
 * Vets a runner path as text (ADR 0025 Amendment 2026-11-02 section 1, "Runner roots"): absolute and canonical (no `.` or
 * `..` component, no trailing slash, no glob, variable, `~` or `=`), no credential directory name, and not the
 * passwd home of this machine or an ancestor of it.
 *
 * @throws {TrustError} `runner_root_invalid`.
 */
export function vetRunnerPath(path: string): void {
  if (!path.startsWith('/')) throw invalid(path, 'it is not absolute');
  if (FORBIDDEN.test(path))
    throw invalid(path, 'it has a glob, variable, tilde, quote, space or "="');
  if (posix.normalize(path) !== path || (path.length > 1 && path.endsWith('/')))
    throw invalid(path, 'it is not canonical');
  const parts = path.split('/').filter((p) => p !== '');
  if (parts.some((p) => CREDENTIAL_DIRS.has(p)))
    throw invalid(path, 'it names a credential directory');
  if (
    parts.some((p, i) => p === '.config' && parts[i + 1]?.startsWith('flowctl'))
  )
    throw invalid(path, 'it names the flowctl store or key directory');
  const home = userInfo().homedir;
  if (path === '/' || home === path || home.startsWith(`${path}/`))
    throw invalid(path, 'it is the home directory of this machine or holds it');
}
