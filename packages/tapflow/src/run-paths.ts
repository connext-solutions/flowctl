import { lstat, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TapflowRunError } from './errors.js';
import type { RunOptions } from './run-args.js';

/** Absolute, checked locations for one run. */
export type RunPaths = {
  readonly reportDir: string;
  readonly junit: string;
  readonly artifacts?: string;
};

const refuse = (message: string): never => {
  throw new TapflowRunError('invalid_input', message);
};

const within = (base: string, target: string, strict: boolean): boolean => {
  const rel = relative(base, target);
  if (rel === '') return !strict;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

async function exists(
  path: string,
): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    return refuse('A report path cannot be inspected.');
  }
}

/**
 * Walks `target` below `base` one component at a time with `lstat`: no component may be a symbolic link,
 * none may be named `.git`, every directory on the way must be a directory, and the last one, when it exists,
 * must be of the wanted kind. A missing component ends the walk (the rest is created by the run).
 */
async function walk(
  base: string,
  target: string,
  what: string,
  want: 'file' | 'dir',
): Promise<string> {
  if (!within(base, target, true))
    return refuse(`${what} must be inside the report directory.`);
  const parts = relative(base, target).split(sep);
  if (parts.some((part) => part.toLowerCase() === '.git'))
    return refuse(`${what} must not go through a .git directory.`);
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await exists(current);
    if (info === undefined) return target;
    if (info.isSymbolicLink())
      return refuse(`${what} goes through a symbolic link.`);
    const last = index === parts.length - 1;
    if (!last && !info.isDirectory())
      return refuse(`${what} goes through something that is not a directory.`);
    if (last && want === 'file' && !info.isFile())
      return refuse(`${what} exists and is not a regular file.`);
    if (last && want === 'dir' && !info.isDirectory())
      return refuse(`${what} exists and is not a real directory.`);
  }
  return target;
}

async function checkBase(reportDir: string): Promise<string> {
  let real: string;
  try {
    real = await realpath(reportDir);
    if (!(await stat(real)).isDirectory()) throw new Error('not a directory');
  } catch {
    return refuse('The report directory does not exist or is not a directory.');
  }
  const home = await realpath(homedir()).catch(() => homedir());
  if (dirname(real) === real || real === home || reportDir === home)
    return refuse(
      'The report directory must not be the filesystem root or the home directory; use a directory made for this run.',
    );
  return real;
}

/**
 * Resolves and checks where a run may write.
 *
 * @remarks `reportDir` (default `cwd`, else the working directory) must be an existing directory that is not
 * the filesystem root or the home directory. It must be a directory the caller owns and that is empty or
 * fresh for this run: Tapflow writes inside `artifactsDir`, so anything planted there before the run is
 * under its hand. `junitPath` (must end in `.xml`) and `artifactsDir` must resolve strictly inside it. Every
 * component of each path below `reportDir` is inspected with `lstat`: a symbolic link (dangling or not), a
 * `.git` component, a non-directory in the middle, an existing `junitPath` that is not a regular file and an
 * existing `artifactsDir` that is not a real directory are all refused. `artifactsDir` may not equal, contain
 * or lie inside `junitPath`. A race between this check and the spawn is not closed.
 * @throws {TapflowRunError} `invalid_input`.
 */
export async function resolveRunPaths(options: RunOptions): Promise<RunPaths> {
  const reportDir = resolve(options.reportDir ?? options.cwd ?? '.');
  await checkBase(reportDir);
  if (!options.junitPath.endsWith('.xml'))
    return refuse('junitPath must end in .xml.');
  const junit = await walk(
    reportDir,
    resolve(reportDir, options.junitPath),
    'junitPath',
    'file',
  );
  if (options.artifactsDir === undefined) return { reportDir, junit };
  const artifacts = await walk(
    reportDir,
    resolve(reportDir, options.artifactsDir),
    'artifactsDir',
    'dir',
  );
  if (within(junit, artifacts, false) || within(artifacts, junit, false))
    return refuse('artifactsDir and junitPath must not overlap.');
  return { reportDir, junit, artifacts };
}

/** Deletes the previous report so that a file found afterwards was written by this run. */
export async function removeStaleReport(junit: string): Promise<void> {
  const info = await exists(junit);
  if (info === undefined) return;
  if (info.isSymbolicLink() || !info.isFile())
    return refuse('junitPath exists and is not a regular file.');
  try {
    await rm(junit, { force: true });
  } catch {
    refuse('The previous JUnit report cannot be removed.');
  }
}
