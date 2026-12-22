import { lstat, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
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

async function nearestReal(path: string): Promise<string> {
  let current = path;
  for (;;) {
    try {
      return await realpath(current);
    } catch {
      const parent = dirname(current);
      if (parent === current)
        return refuse('A report path has no existing parent.');
      current = parent;
    }
  }
}

async function exists(
  path: string,
): Promise<ReturnType<typeof lstat> | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    return refuse('A report path cannot be inspected.');
  }
}

async function contain(
  base: string,
  realBase: string,
  given: string,
  what: string,
): Promise<string> {
  const target = resolve(base, given);
  if (!within(base, target, true))
    return refuse(`${what} must be inside the report directory.`);
  const parent = await nearestReal(dirname(target));
  if (!within(realBase, parent, false))
    return refuse(
      `${what} resolves outside the report directory through a link.`,
    );
  return target;
}

/**
 * Resolves and checks where a run may write.
 *
 * @remarks `junitPath` must resolve strictly inside `reportDir` (default `cwd`, else the working directory)
 * and end in `.xml`; `artifactsDir` must resolve strictly inside it too. The nearest existing parent of each
 * is resolved with `realpath` and must stay inside the real report directory, so a symbolic link in the path
 * cannot lead out. An existing `junitPath` must be a regular file and not a link; an existing `artifactsDir`
 * a real directory. A race between this check and the spawn is not closed: the report directory is expected
 * to be one the caller owns.
 * @throws {TapflowRunError} `invalid_input`.
 */
export async function resolveRunPaths(options: RunOptions): Promise<RunPaths> {
  const reportDir = resolve(options.reportDir ?? options.cwd ?? '.');
  let realBase: string;
  try {
    realBase = await realpath(reportDir);
  } catch {
    return refuse('The report directory does not exist.');
  }
  const base = reportDir;
  if (!options.junitPath.endsWith('.xml'))
    return refuse('junitPath must end in .xml.');
  const junit = await contain(base, realBase, options.junitPath, 'junitPath');
  const info = await exists(junit);
  if (info !== undefined && (info.isSymbolicLink() || !info.isFile()))
    return refuse('junitPath exists and is not a regular file.');
  if (options.artifactsDir === undefined) return { reportDir, junit };
  const artifacts = await contain(
    base,
    realBase,
    options.artifactsDir,
    'artifactsDir',
  );
  const dir = await exists(artifacts);
  if (dir !== undefined && (dir.isSymbolicLink() || !dir.isDirectory()))
    return refuse('artifactsDir exists and is not a real directory.');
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
