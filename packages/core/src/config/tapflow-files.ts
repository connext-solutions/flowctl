import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ConfigError } from '../foundation/index.js';

/** The most directories `matchFlows` reads and the most files it returns before it gives up. */
export const FLOW_LIMITS = { directories: 10_000, matches: 500 } as const;

/** True when `p` is `root` or inside it; both are real paths. */
export const isUnder = (root: string, p: string): boolean =>
  p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** An open file that passed the checks of {@link openContained}. The caller closes `fd`. */
export interface ContainedFile {
  fd: number;
  size: number;
  /** The real path the file had when it was checked. */
  path: string;
}

/**
 * Opens `path` for reading without trusting what `resolveTapflow` checked earlier: `O_NOFOLLOW` (a link is refused),
 * `O_NONBLOCK` (a FIFO cannot hang the open), then on the descriptor a regular file, `nlink` of 1 (a hard link is
 * refused), at most `maxBytes`, and a real path still inside `root` that names the same file (same device and inode).
 *
 * @param root the real path of the config's directory.
 * @throws {ConfigError} for each refusal; no descriptor stays open then.
 */
export function openContained(
  path: string,
  o: { root: string; maxBytes: number },
): ContainedFile {
  const refused = (why: string): ConfigError =>
    new ConfigError(`${path} ${why}; refused.`);
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
  } catch {
    throw refused('cannot be opened as a plain file');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw refused('is not a regular file');
    if (st.nlink !== 1) throw refused('has more than one hard link');
    if (st.size > o.maxBytes) throw refused('is larger than the allowed size');
    const real = realpathSync(path);
    if (!isUnder(realpathSync(o.root), real))
      throw refused('is outside the config directory');
    const now = statSync(real);
    if (now.ino !== st.ino || now.dev !== st.dev)
      throw refused('changed while it was opened');
    return { fd, size: st.size, path: real };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

const SPECIAL = /[.+^${}()|[\]\\]/g;

const segmentPattern = (seg: string): RegExp =>
  new RegExp(
    `^${seg.replace(SPECIAL, '\\$&').replaceAll('*', '[^/]*').replaceAll('?', '[^/]')}$`,
    'u',
  );

/**
 * Expands the `tapflow.flows` globs under `root` the way the schema promises: no symbolic link is followed or matched,
 * a wildcard never matches a dot-leading name (so `.tapflow` is reached only when written), every match is a regular
 * `.yaml` or `.yml` file whose real path is inside `root`, and none starts with `-`.
 *
 * @returns absolute real paths, sorted and without duplicates.
 * @throws {ConfigError} when more than {@link FLOW_LIMITS} directories are read or files match, or a match is unsafe.
 */
export function matchFlows(root: string, globs: readonly string[]): string[] {
  const realRoot = realpathSync(root);
  const found = new Set<string>();
  let visited = 0;
  const enter = (
    dir: string,
  ): { name: string; dir: boolean; file: boolean }[] => {
    visited += 1;
    if (visited > FLOW_LIMITS.directories)
      throw new ConfigError(
        `tapflow.flows reads more than ${FLOW_LIMITS.directories} directories; narrow the globs.`,
      );
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.isSymbolicLink())
      .map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }));
  };
  const add = (file: string): void => {
    const real = realpathSync(file);
    const rel = relative(realRoot, real);
    if (!isUnder(realRoot, real) || rel.startsWith('-'))
      throw new ConfigError(`tapflow.flows match ${rel} is not allowed.`);
    found.add(real);
    if (found.size > FLOW_LIMITS.matches)
      throw new ConfigError(
        `tapflow.flows matches more than ${FLOW_LIMITS.matches} files; narrow the globs.`,
      );
  };
  const walk = (dir: string, segs: string[], i: number): void => {
    const seg = segs[i];
    if (seg === undefined) return;
    const last = i === segs.length - 1;
    if (seg === '**') {
      walk(dir, segs, i + 1);
      for (const e of enter(dir))
        if (e.dir && !e.name.startsWith('.')) walk(join(dir, e.name), segs, i);
      return;
    }
    if (/[*?]/.test(seg)) {
      const re = segmentPattern(seg);
      for (const e of enter(dir)) {
        if (e.name.startsWith('.') || !re.test(e.name)) continue;
        if (last && e.file) add(join(dir, e.name));
        else if (!last && e.dir) walk(join(dir, e.name), segs, i + 1);
      }
      return;
    }
    const next = join(dir, seg);
    const info = lstatSync(next, { throwIfNoEntry: false });
    if (info === undefined || info.isSymbolicLink()) return;
    if (last && info.isFile()) add(next);
    else if (!last && info.isDirectory()) walk(next, segs, i + 1);
  };
  for (const g of globs)
    walk(
      realRoot,
      g.split('/').filter((s) => s !== ''),
      0,
    );
  return [...found].sort();
}
