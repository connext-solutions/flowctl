import { lstat, realpath, stat } from 'node:fs/promises';
import { cleanText } from './clean-text.js';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Reports a refused path; it throws the error class of the caller. */
export type Fail = (message: string) => never;

/** What {@link confine} requires of the last component. */
export type Kind = 'file' | 'dir';

/** Rules of one {@link confine} call. */
export type ConfineRules = {
  readonly what: string;
  readonly kind: Kind;
  readonly fail: Fail;
  /** Refuse any component whose name starts with a dot. */
  readonly noDots?: boolean;
  /** Refuse a component that is `.git` (any case, with trailing dots or blanks, or hidden characters). */
  readonly noGit?: boolean;
  /** Refuse a file with more than one hard link. */
  readonly single?: boolean;
  /** The root as the caller spelled it: an absolute `given` under it is moved to the real root. */
  readonly lexical?: string;
  /** Refuse a path that does not exist. */
  readonly mustExist?: boolean;
};

/** True when `target` is inside `base` (strictly, unless `strict` is false and they are equal). */
export function within(base: string, target: string, strict: boolean): boolean {
  const rel = relative(base, target);
  if (rel === '') return !strict;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** `lstat`, or `undefined` for a clean ENOENT; any other error is a refusal. */
export async function lstatOrMissing(
  path: string,
  fail: Fail,
): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    return fail('A path cannot be inspected.');
  }
}

/**
 * Resolves a root directory to its real path and checks it is a directory that is not the filesystem root
 * (nor the home directory when `forbidHome`).
 *
 * @remarks A symbolic link given as the root is followed once, here; every later check is made below the
 * returned real path.
 */
export async function realRoot(
  root: string,
  what: string,
  fail: Fail,
  forbidHome: boolean,
): Promise<string> {
  if (!isAbsolute(root)) return fail(`${what} must be an absolute path.`);
  let real: string;
  try {
    real = await realpath(root);
    if (!(await stat(real)).isDirectory()) throw new Error('not a directory');
  } catch {
    return fail(`${what} does not exist or is not a directory.`);
  }
  const home = await realpath(homedir()).catch(() => homedir());
  if (dirname(real) === real || (forbidHome && real === home))
    return fail(
      `${what} must not be the filesystem root${forbidHome ? ' or the home directory' : ''}.`,
    );
  return real;
}

/**
 * Checks that `given` lies strictly inside the real directory `base`, walking it one component at a time
 * with `lstat`.
 *
 * @remarks A relative `given` is taken relative to `base`; an absolute one must already be inside it. No
 * component may be a symbolic link (dangling or not), none may start with a dot when `noDots`, every
 * directory on the way must be a directory, and the last component must be of `kind` when it exists. A
 * missing component ends the walk unless `mustExist`.
 * @returns The absolute path (under `base`).
 */
export async function confine(
  base: string,
  given: string,
  rules: ConfineRules,
): Promise<string> {
  const { what, kind, fail } = rules;
  const moved =
    rules.lexical !== undefined &&
    isAbsolute(given) &&
    within(rules.lexical, given, false)
      ? join(base, relative(rules.lexical, given))
      : given;
  const target = resolve(base, moved);
  if (!within(base, target, true))
    return fail(
      `${what} must be inside ${rules.mustExist ? 'its root' : 'the report directory'}.`,
    );
  const parts = relative(base, target).split(sep);
  if (rules.noDots === true && parts.some((part) => part.startsWith('.')))
    return fail(`${what} must not have a component that starts with a dot.`);
  if (
    rules.noGit === true &&
    parts.some(
      (part) =>
        cleanText(part)
          .toLowerCase()
          .replace(/[\s.]+$/, '') === '.git',
    )
  )
    return fail(`${what} must not go through a .git directory.`);
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstatOrMissing(current, fail);
    if (info === undefined)
      return rules.mustExist === true
        ? fail(`${what} does not exist.`)
        : target;
    if (info.isSymbolicLink())
      return fail(`${what} goes through a symbolic link.`);
    const last = index === parts.length - 1;
    if (!last && !info.isDirectory())
      return fail(`${what} goes through something that is not a directory.`);
    if (last && kind === 'file' && !info.isFile())
      return fail(`${what} exists and is not a regular file.`);
    if (last && rules.single === true && info.nlink > 1)
      return fail(`${what} has more than one hard link.`);
    if (last && kind === 'dir' && !info.isDirectory())
      return fail(`${what} exists and is not a real directory.`);
  }
  return target;
}
