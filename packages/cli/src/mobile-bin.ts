import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { ConfigError } from '@flowctl/core';
import { childEnv } from '@flowctl/tapflow';
import type { CliDeps } from './deps.js';
import { terminalSafe } from './summary.js';

/** `path` with the longest existing part replaced by its real path, so a link in front of a missing folder counts. */
function realish(path: string): string {
  const missing: string[] = [];
  let cur = path;
  for (;;) {
    try {
      return join(realpathSync(cur), ...missing.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return path;
      missing.push(basename(cur));
      cur = parent;
    }
  }
}

/** True when `path` is `root` or inside it, as written and by real path; `root` is a real path. */
function inside(root: string, path: string): boolean {
  const under = (p: string): boolean => p === root || p.startsWith(root + sep);
  return under(path) || under(realish(path));
}

/** What `mobile run` starts: the executable (`undefined` lets the package use `tapflow`) and the child's environment. */
export interface Launcher {
  bin?: string;
  env: Record<string, string | undefined>;
}

/**
 * The absolute `tapflow` executable and the child environment for a run in the repository at `root`.
 *
 * @remarks `tapflow` is looked up only in the absolute entries of the caller's `PATH`: an empty, `.` or relative entry
 *   never counts, because the run starts in the repository, and a committed `bin/tapflow` must never receive the
 *   token. An executable inside `root` (also through a link) is refused, and entries inside `root` are dropped from
 *   the child's `PATH`. `deps.tapflowBin` (a test seam, never set by the real CLI) skips the lookup.
 * @throws {ConfigError} when no executable is found, or the first one found is inside the repository.
 */
export function launcherFor(deps: CliDeps, root: string): Launcher {
  const base = childEnv(deps.env ?? {});
  const entries = (deps.env?.PATH ?? '')
    .split(':')
    .filter((e) => e !== '' && isAbsolute(e));
  const safe = entries.filter((e) => !inside(root, e));
  const env = { ...base, PATH: safe.join(':') };
  if (deps.tapflowBin !== undefined) return { bin: deps.tapflowBin, env };
  let refusal: string | undefined;
  for (const entry of entries) {
    const candidate = join(entry, 'tapflow');
    let found = false;
    try {
      found = statSync(candidate).isFile();
    } catch {
      continue;
    }
    if (!found) continue;
    if (inside(root, candidate))
      throw new ConfigError(
        `tapflow was found inside this repository (${terminalSafe(candidate, 200, true)}); flowctl refuses to run a program the repository holds with your token. Install Tapflow outside the repository.`,
      );
    try {
      accessSync(candidate, constants.X_OK);
      return { bin: candidate, env };
    } catch {
      refusal = `${terminalSafe(candidate, 200, true)} exists but is not executable (permission denied)`;
    }
  }
  throw new ConfigError(
    refusal ??
      'tapflow executable not found on an absolute PATH entry; install Tapflow (https://www.tapflow.dev) and put its folder on PATH',
  );
}
