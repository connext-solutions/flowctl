import dayjs from 'dayjs';
import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { TrustError } from '../errors.js';
import { type EntryCounts, countEntries, resignStore } from '../rotate-sign.js';
import type { TrustStore } from '../store.js';
import { splitRunnerRoot, vetRunnerPath } from './roots.js';

/** What `trust export --for-ci` was asked for, as typed. */
export interface ExportRequest {
  dir: string;
  layout?: string | undefined;
  runnerRoots: string[];
  expires?: string | undefined;
}

/** A checked request: everything the owner is shown, decided before any prompt and before anything is written. */
export interface ExportPlan {
  dir: string;
  layout: 'signed';
  days: number;
  bundleId: string;
  bundleSeq: number;
  createdAt: string;
  expires: string;
  head: string | undefined;
  /** Project name to its runner path. */
  runnerRoots: Record<string, string>;
  /** Project name to the source project root. */
  sources: Record<string, string>;
  counts: EntryCounts;
}

const usage = (
  kind: 'layout_invalid' | 'expires_invalid',
  m: string,
): TrustError => new TrustError(kind, m);

function checkDir(store: TrustStore, dir: string): string {
  const abs = resolve(dir);
  if (abs === store.dir || abs.startsWith(`${store.dir}${sep}`))
    throw new TrustError(
      'trust_entry_invalid',
      'The bundle directory must not be inside the trust store.',
    );
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    if (!lstatSafe(dirname(abs)))
      throw new TrustError(
        'trust_entry_invalid',
        `The parent directory of ${abs} does not exist.`,
      );
    return abs;
  }
  if (!st.isDirectory() || readdirSync(abs).length > 0)
    throw new TrustError(
      'bundle_dir_not_empty',
      `${abs} exists and is not an empty directory; choose a new directory.`,
    );
  return abs;
}

const lstatSafe = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Maps every project of the store to one runner path from the `--runner-root` values.
 *
 * @throws {TrustError} `runner_root_invalid` for a path that fails {@link vetRunnerPath}, a source that is no project
 *   root of the store, a project mapped twice (more than one runner path per project is not built yet), a project
 *   left out, or a runner path used twice.
 */
function mapRoots(store: TrustStore, values: string[]) {
  const byRoot = new Map(
    Object.entries(store.data.projects).map(([name, p]) => [p.root, name]),
  );
  const runnerRoots: Record<string, string> = {};
  const sources: Record<string, string> = {};
  for (const v of values) {
    const { source, runner } = splitRunnerRoot(v);
    vetRunnerPath(runner);
    const name = byRoot.get(source);
    if (name === undefined)
      throw new TrustError(
        'runner_root_invalid',
        `${source} is not the root of a project in this store.`,
      );
    if (Object.hasOwn(runnerRoots, name))
      throw new TrustError(
        'runner_root_invalid',
        `Project "${name}" has more than one runner path; one is supported.`,
      );
    runnerRoots[name] = runner;
    sources[name] = source;
  }
  const paths = Object.values(runnerRoots);
  if (new Set(paths).size !== paths.length)
    throw new TrustError(
      'runner_root_invalid',
      'Two projects share one runner path.',
    );
  const missing = Object.keys(store.data.projects).find(
    (n) => !Object.hasOwn(runnerRoots, n),
  );
  if (missing !== undefined || paths.length === 0)
    throw new TrustError(
      'runner_root_invalid',
      `Every project needs a --runner-root; "${missing ?? 'none'}" has none.`,
    );
  return { runnerRoots, sources };
}

/**
 * The checks of an export's options that need neither the store nor a file: the layout and `--expires`.
 *
 * @returns the number of days the bundle is valid.
 * @throws {TrustError} `layout_invalid` or `expires_invalid` (usage errors, exit 2).
 */
export function checkExportOptions(req: {
  layout?: string | undefined;
  expires?: string | undefined;
}): number {
  if (req.layout !== 'signed')
    throw usage(
      'layout_invalid',
      req.layout === 'uid'
        ? '--layout uid is not built yet; use --layout signed.'
        : '--layout must be signed (uid is not built yet).',
    );
  const days = req.expires === undefined ? 30 : Number(req.expires);
  if (!/^[0-9]+$/.test(req.expires ?? '30') || days < 1 || days > 90)
    throw usage(
      'expires_invalid',
      '--expires is a whole number of days, 1 to 90.',
    );
  return days;
}

/**
 * Checks `trust export --for-ci` and returns what it would do, writing nothing (ADR 0025 Amendment 2026-11-02 section
 * 1). Every refusal that needs no terminal comes from here, before the first prompt.
 *
 * @param now the clock of the bundle's `createdAt` and `expires`.
 * @remarks Built so far: the `signed` layout, one runner path per project, and no `--force-new`, `--keep-root` or
 *   `--store-dir`. A store with `destructiveConfirm` or `handWritten` entries is refused, because nothing verifies
 *   them yet (ADR 0049).
 * @throws {TrustError} `layout_invalid`, `expires_invalid`, `bundle_dir_not_empty`, `runner_root_invalid`,
 *   `export_root_outside_project`, `trust_entry_invalid` (a `ci` store, an unsupported section, a bundle directory
 *   inside the store), `trust_tampered` (`export_unverified`) when a signed entry does not verify.
 */
export function planExport(
  store: TrustStore,
  req: ExportRequest,
  now: Date = new Date(),
): ExportPlan {
  const days = checkExportOptions(req);
  if (store.isCi || store.data.ci !== undefined)
    throw new TrustError(
      'trust_entry_invalid',
      'This trust store is marked ci and is read-only; export from the owner machine.',
    );
  for (const section of ['destructiveConfirm', 'handWritten'] as const)
    if (store.data[section].length > 0)
      throw new TrustError(
        'trust_entry_invalid',
        `The ${section} section cannot be exported yet; remove it or wait for the next slice (ADR 0049).`,
      );
  const dir = checkDir(store, req.dir);
  const { runnerRoots, sources } = mapRoots(store, req.runnerRoots);
  for (const r of store.data.roots) {
    if (r.purpose !== 'flows') continue;
    if (
      !Object.values(sources).some(
        (s) => r.path === s || r.path.startsWith(`${s}/`),
      )
    )
      throw new TrustError(
        'export_root_outside_project',
        `The flows root ${r.path} is not inside any project root; it cannot be mapped to a runner path.`,
      );
  }
  try {
    resignStore(store);
  } catch (e) {
    if (e instanceof TrustError && e.kind === 'rotate_unverified')
      throw new TrustError(
        'trust_tampered',
        `The store does not verify, so it is not exported: ${e.message}`,
        'export_unverified',
      );
    throw e;
  }
  const at = dayjs(now);
  return {
    dir,
    layout: 'signed',
    days,
    bundleId: randomUUID(),
    bundleSeq: (store.data.exportSeq?.value ?? 0) + 1,
    createdAt: at.toISOString(),
    expires: at.add(days, 'day').toISOString(),
    head: store.data.head,
    runnerRoots,
    sources,
    counts: countEntries(store.data),
  };
}
