import { readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  confine,
  lstatOrMissing,
  realRoot,
  within,
  type Fail,
} from './confine.js';
import { TapflowRunError } from './errors.js';
import type { RunOptions } from './run-args.js';

/** Absolute, checked locations for one run. */
export type RunPaths = {
  /** The real path of the report directory. */
  readonly reportDir: string;
  readonly junit: string;
  readonly artifacts?: string;
  /** The flow files, as absolute real paths under the flows root. */
  readonly flows: readonly string[];
};

const refuse: Fail = (message) => {
  throw new TapflowRunError('invalid_input', message);
};
const FRESH = ' Pass a dedicated, empty reportDir made for this run.';

const FLOW_EXTENSIONS = ['.yaml', '.yml'];

async function checkFlows(options: RunOptions): Promise<string[]> {
  const lexical = resolve(options.flowsRoot);
  const root = await realRoot(options.flowsRoot, 'flowsRoot', refuse, false);
  const found: string[] = [];
  for (const flow of options.flows) {
    if (!FLOW_EXTENSIONS.some((ext) => flow.endsWith(ext)))
      refuse('Every flow file must end in .yaml or .yml.');
    found.push(
      await confine(root, flow, {
        lexical,
        what: 'A flow file',
        kind: 'file',
        fail: refuse,
        noDots: true,
        mustExist: true,
      }),
    );
  }
  return found;
}

/**
 * Resolves and checks where a run reads and writes.
 *
 * @remarks `reportDir` is required and must be an existing directory that is not the filesystem root or the
 * home directory. Pass a dedicated, empty directory made for this run: Tapflow writes inside `artifactsDir`,
 * and a path the repository picks (`pom.xml`, `build.xml`, `.github/workflows`) must never be reachable.
 * A symbolic link given as `reportDir` is followed once; the walk and the returned paths use its real path.
 * `junitPath` (must end in `.xml`) and `artifactsDir` are relative to it (an absolute one must be inside it).
 * Every component below it is inspected with `lstat`: no symbolic link (dangling or not), no component that
 * starts with a dot, nothing but directories on the way. `junitPath` must not exist, or be an empty regular
 * file; `artifactsDir` must not exist, or be an empty directory. `artifactsDir` may not equal, contain or
 * lie inside `junitPath`: Tapflow may clear `artifactsDir`, which would delete the report. Flow files must
 * end in `.yaml` or `.yml` and exist under `flowsRoot` (absolute directory) by the same walk (no link, no
 * dot-leading component); a relative flow path is relative to `flowsRoot`. A race between this check and the
 * spawn is not closed.
 * @throws {TapflowRunError} `invalid_input`.
 */
export async function resolveRunPaths(options: RunOptions): Promise<RunPaths> {
  const lexical = resolve(options.reportDir);
  const reportDir = await realRoot(
    options.reportDir,
    'reportDir',
    (message) => refuse(`${message}${FRESH}`),
    true,
  );
  if (!options.junitPath.endsWith('.xml'))
    return refuse('junitPath must end in .xml.');
  const flows = await checkFlows(options);
  const junit = await confine(reportDir, options.junitPath, {
    lexical,
    what: 'junitPath',
    kind: 'file',
    fail: refuse,
    noDots: true,
  });
  const report = await lstatOrMissing(junit, refuse);
  if (report !== undefined && report.size > 0)
    return refuse(`junitPath already holds data.${FRESH}`);
  if (options.artifactsDir === undefined) return { reportDir, junit, flows };
  const artifacts = await confine(reportDir, options.artifactsDir, {
    lexical,
    what: 'artifactsDir',
    kind: 'dir',
    fail: refuse,
    noDots: true,
  });
  const [lj, la] = [junit.toLowerCase(), artifacts.toLowerCase()];
  if (within(lj, la, false) || within(la, lj, false))
    return refuse(
      'artifactsDir and junitPath must not overlap: Tapflow may clear artifactsDir and delete the report.',
    );
  if ((await lstatOrMissing(artifacts, refuse)) !== undefined) {
    const entries = await readdir(artifacts).catch(() => ['?']);
    if (entries.length > 0) return refuse(`artifactsDir is not empty.${FRESH}`);
  }
  return { reportDir, junit, artifacts, flows };
}

/** Deletes an empty report file left in place, so that a file found afterwards was written by this run. */
export async function removeStaleReport(junit: string): Promise<void> {
  const info = await lstatOrMissing(junit, refuse);
  if (info === undefined) return;
  if (info.isSymbolicLink() || !info.isFile() || info.size > 0)
    return refuse(`junitPath is not an empty regular file.${FRESH}`);
  try {
    await rm(junit, { force: true });
  } catch {
    refuse('The previous JUnit report cannot be removed.');
  }
}
