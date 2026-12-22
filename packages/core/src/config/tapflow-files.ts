import {
  closeSync,
  constants,
  fstatSync,
  opendirSync,
  openSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ConfigError, escapeHidden } from '../foundation/index.js';
import { globMatch } from './tapflow-glob.js';

/** What `matchFlows` reads and returns before it gives up with a `ConfigError`. */
export interface FlowLimits {
  /** Distinct directories read. */
  directories: number;
  /** Directory entries scanned in all. */
  entries: number;
  /** Entries one directory may hold. */
  perDirectory: number;
  /** Files returned. */
  matches: number;
  /** Work of the glob matcher in all: each comparison costs (glob segment length x name length) units. */
  ops: number;
}

/** The limits `matchFlows` uses unless a test passes lower ones. */
export const FLOW_LIMITS: FlowLimits = {
  directories: 10_000,
  entries: 100_000,
  perDirectory: 10_000,
  matches: 200,
  ops: 300_000_000,
};

const TOOL_DIRS: ReadonlySet<string> = new Set(['.tapflow', '.maestro']);

/** True when `p` is `root` or inside it; both are real paths. */
export const isUnder = (root: string, p: string): boolean =>
  p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** True when a segment of `rel` starts with a dot, other than a first segment of `.tapflow` or `.maestro` if allowed. */
const hasDotSegment = (rel: string, toolDir: boolean): boolean =>
  rel
    .split(sep)
    .some(
      (seg, i) =>
        seg.startsWith('.') && !(toolDir && i === 0 && TOOL_DIRS.has(seg)),
    );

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
 * refused), at most `maxBytes`, and a real path still inside `root` with no dot-leading segment (a first segment of
 * `.tapflow` or `.maestro` only with `toolDir`) that names the same file (same device and inode).
 *
 * @param o.root the real path of the config's directory.
 * @param o.afterOpen test seam: runs between the open and the checks.
 * @throws {ConfigError} for each refusal and for every file-system failure; the message holds a path relative to
 *   `root`, and no descriptor stays open then.
 */
export function openContained(
  path: string,
  o: {
    root: string;
    maxBytes: number;
    toolDir?: boolean;
    afterOpen?: () => void;
  },
): ContainedFile {
  const shown = shownPath(o.root, path);
  const refused = (why: string): ConfigError =>
    new ConfigError(`${shown} ${why}; refused.`);
  if (typeof constants.O_NOFOLLOW !== 'number')
    throw refused('cannot be opened safely on this system (no O_NOFOLLOW)');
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
    o.afterOpen?.();
    const st = fstatSync(fd);
    if (!st.isFile()) throw refused('is not a regular file');
    const realRoot = realpathSync(o.root);
    const real = realpathSync(path);
    if (!isUnder(realRoot, real))
      throw refused('is outside the config directory');
    if (hasDotSegment(relative(realRoot, real), o.toolDir === true))
      throw refused('resolves into a dot-leading folder');
    const now = statSync(real);
    if (now.ino !== st.ino || now.dev !== st.dev)
      throw refused('changed while it was opened');
    if (st.nlink !== 1) throw refused('has more than one hard link');
    if (st.size > o.maxBytes) throw refused('is larger than the allowed size');
    return { fd, size: st.size, path: real };
  } catch (e) {
    closeSync(fd);
    throw e instanceof ConfigError ? e : refused('cannot be checked');
  }
}

/** `path` relative to the real `root` (or to `root` as given), never absolute. */
function shownPath(root: string, path: string): string {
  const plain = relative(root, path);
  if (!plain.startsWith('..')) return plain;
  try {
    return relative(realpathSync(root), path);
  } catch {
    return plain;
  }
}

interface Entry {
  name: string;
  key: string;
  dir: boolean;
  file: boolean;
}

/**
 * Expands the `tapflow.flows` globs under `root`: no symbolic link is followed or matched, a wildcard never matches a
 * dot-leading name (so `.tapflow` is reached only when written), names compare in NFC (a decomposed name on disk
 * matches its composed glob), every match is a regular `.yaml` or `.yml` file inside `root`, and a match with a path
 * segment starting with `-` is skipped. A glob that matches nothing is an error. Files are counted once by device and
 * inode.
 *
 * @param limits lower limits for a test; see {@link FLOW_LIMITS}.
 * @returns absolute real paths as they are on disk, sorted and without duplicates.
 * @throws {ConfigError} when a glob matches nothing, a limit is exceeded or the root cannot be read; messages hold
 *   paths relative to `root` only.
 */
export function matchFlows(
  root: string,
  globs: readonly string[],
  limits: Partial<FlowLimits> = {},
): string[] {
  const lim = { ...FLOW_LIMITS, ...limits };
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    throw new ConfigError(
      'tapflow.flows: the config directory cannot be read.',
    );
  }
  const listings = new Map<string, Entry[]>();
  let scanned = 0;
  const list = (dir: string): Entry[] => {
    const known = listings.get(dir);
    if (known !== undefined) return known;
    if (listings.size >= lim.directories)
      throw new ConfigError(
        `tapflow.flows reads more than ${lim.directories} directories; narrow the globs.`,
      );
    const out: Entry[] = [];
    listings.set(dir, out);
    try {
      const d = opendirSync(dir);
      try {
        for (let e = d.readSync(); e !== null; e = d.readSync()) {
          scanned += 1;
          if (out.length >= lim.perDirectory || scanned > lim.entries)
            throw new ConfigError(
              `tapflow.flows scans too many entries (in ${relative(realRoot, dir) || '.'}); narrow the globs.`,
            );
          if (!e.isSymbolicLink())
            out.push({
              name: e.name,
              key: e.name.normalize('NFC'),
              dir: e.isDirectory(),
              file: e.isFile(),
            });
        }
      } finally {
        d.closeSync();
      }
    } catch (e) {
      if (e instanceof ConfigError) throw e;
    }
    return out;
  };
  const files = new Map<string, string>();
  const add = (file: string): 'ok' | 'dash' | 'link' | 'skip' => {
    let real: string;
    let st;
    try {
      real = realpathSync(file);
      st = statSync(real);
    } catch {
      return 'skip';
    }
    if (st.nlink !== 1) return 'link';
    const rel = relative(realRoot, real);
    if (!isUnder(realRoot, real) || hasDotSegment(rel, true))
      throw new ConfigError(`tapflow.flows match ${rel} is not allowed.`);
    if (rel.split(sep).some((s) => s.startsWith('-'))) return 'dash';
    const key = `${st.dev}:${st.ino}`;
    const known = files.get(key);
    if (known === undefined || real < known) files.set(key, real);
    if (files.size > lim.matches)
      throw new ConfigError(
        `tapflow.flows matches more than ${lim.matches} files; narrow the globs.`,
      );
    return 'ok';
  };
  let ops = 0;
  for (const g of [...new Set(globs)]) {
    const shownGlob = escapeHidden(g);
    let skippedDash = 0;
    let skippedLink = 0;
    const segs = g
      .normalize('NFC')
      .split('/')
      .filter((s) => s !== '');
    const seen = new Set<string>();
    let hits = 0;
    const walk = (dir: string, i: number): void => {
      const seg = segs[i];
      const mark = `${i}|${dir}`;
      if (seg === undefined || seen.has(mark)) return;
      seen.add(mark);
      const last = i === segs.length - 1;
      const entries = list(dir);
      if (seg === '**') {
        walk(dir, i + 1);
        for (const e of entries)
          if (e.dir && !e.key.startsWith('.')) walk(join(dir, e.name), i);
        return;
      }
      const wild = seg.includes('*');
      const prefix = seg.slice(0, wild ? seg.indexOf('*') : seg.length);
      const shortest = seg.length - (seg.split('*').length - 1);
      for (const e of entries) {
        if (wild) {
          if (
            e.key.startsWith('.') ||
            e.key.length < shortest ||
            !e.key.startsWith(prefix)
          )
            continue;
          ops += Math.max(1, seg.length * e.key.length);
          if (ops > lim.ops)
            throw new ConfigError(
              'tapflow.flows needs too much matching work; narrow the globs.',
            );
          if (!globMatch(seg, e.key)) continue;
        } else if (e.key !== seg) continue;
        if (last && e.file) {
          const r = add(join(dir, e.name));
          if (r === 'ok') hits += 1;
          else if (r === 'dash') skippedDash += 1;
          else if (r === 'link') skippedLink += 1;
        } else if (!last && e.dir) walk(join(dir, e.name), i + 1);
      }
    };
    walk(realRoot, 0);
    if (hits === 0)
      throw new ConfigError(
        skippedDash > 0
          ? `tapflow.flows: "${shownGlob}" matches only paths with a segment that starts with -, which are skipped.`
          : skippedLink > 0
            ? `tapflow.flows: "${shownGlob}" only matches hard-linked files, which are refused.`
            : `tapflow.flows: "${shownGlob}" matches no file.`,
      );
  }
  return [...files.values()].sort();
}
