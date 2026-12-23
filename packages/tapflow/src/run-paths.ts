import { mkdir, readdir } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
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
const FRESH = ' Pass a dedicated, fresh reportDir made for this run.';

const FLOW_EXTENSIONS = ['.yaml', '.yml'];

async function checkFlows(
  options: RunOptions,
): Promise<{ root: string; files: string[] }> {
  const lexical = resolve(options.flowsRoot);
  const root = await realRoot(options.flowsRoot, 'flowsRoot', refuse, false);
  const files: string[] = [];
  for (const flow of options.flows) {
    if (!FLOW_EXTENSIONS.some((ext) => flow.endsWith(ext)))
      refuse('Every flow file must end in .yaml or .yml.');
    files.push(
      await confine(root, flow, {
        what: 'A flow file',
        kind: 'file',
        fail: refuse,
        lexical,
        noGit: true,
        single: true,
        mustExist: true,
      }),
    );
  }
  return { root, files };
}

/**
 * Returns the real path of the report directory, creating it when it does not exist yet (its parent must).
 * An existing directory must be empty: a dedicated, fresh one.
 */
async function freshReportDir(given: string): Promise<string> {
  const lexical = resolve(given);
  const fail: Fail = (message) => refuse(`${message}${FRESH}`);
  if (!isAbsolute(given)) return fail('reportDir must be an absolute path.');
  if ((await lstatOrMissing(lexical, fail)) === undefined) {
    try {
      await mkdir(lexical);
    } catch {
      return fail('reportDir does not exist and cannot be created.');
    }
  }
  const real = await realRoot(given, 'reportDir', fail, true);
  if ((await readdir(real).catch(() => ['?'])).length > 0)
    return fail('reportDir is not empty.');
  return real;
}

const fold = (path: string): string => path.normalize('NFC').toLowerCase();

/**
 * Resolves and checks where a run reads and writes.
 *
 * @remarks `reportDir` is required and must be a dedicated, fresh directory: empty, or not yet existing (its
 * parent must exist; it is created). Because it is empty it is never `/`, the home directory, the working
 * directory or `flowsRoot` (or an ancestor of any of them): each holds something, and the first two are also
 * refused by name, so nothing the repository owns can be reached. A symbolic link given as `reportDir` is followed once; the walk and the returned paths use its real
 * path. `junitPath` (must end in `.xml`) and `artifactsDir` are relative to it (an absolute one must be
 * inside it); every component below is inspected with `lstat`: no symbolic link (dangling or not), no
 * component that starts with a dot, nothing but directories on the way. Neither may exist yet. `artifactsDir`
 * may not equal, contain or lie inside `junitPath` (compared after Unicode NFC folding and lower-casing, as a
 * case-insensitive file system would): Tapflow may clear `artifactsDir`, which would delete the report. Flow
 * files must end in `.yaml` or `.yml` and exist under `flowsRoot` (absolute directory) by the same walk, with
 * no symbolic link, no `.git` component, one hard link; dot-leading directories such as `.tapflow` and
 * `.maestro` are allowed there. A relative flow path is relative to `flowsRoot`. A race between this check and
 * the spawn is not closed.
 * @throws {TapflowRunError} `invalid_input`.
 */
export async function resolveRunPaths(options: RunOptions): Promise<RunPaths> {
  const lexical = resolve(options.reportDir);
  if (!options.junitPath.endsWith('.xml'))
    return refuse('junitPath must end in .xml.');
  const flows = await checkFlows(options);
  const reportDir = await freshReportDir(options.reportDir);
  const junit = await confine(reportDir, options.junitPath, {
    what: 'junitPath',
    kind: 'file',
    fail: refuse,
    lexical,
    noDots: true,
  });
  if ((await lstatOrMissing(junit, refuse)) !== undefined)
    return refuse(`junitPath already exists.${FRESH}`);
  if (options.artifactsDir === undefined)
    return { reportDir, junit, flows: flows.files };
  const artifacts = await confine(reportDir, options.artifactsDir, {
    what: 'artifactsDir',
    kind: 'dir',
    fail: refuse,
    lexical,
    noDots: true,
  });
  const [lj, la] = [fold(junit), fold(artifacts)];
  if (within(lj, la, false) || within(la, lj, false))
    return refuse(
      'artifactsDir and junitPath must not overlap: Tapflow may clear artifactsDir and delete the report.',
    );
  if ((await lstatOrMissing(artifacts, refuse)) !== undefined)
    return refuse(`artifactsDir already exists.${FRESH}`);
  return { reportDir, junit, artifacts, flows: flows.files };
}

/** Creates the directory of the report inside the (checked) report directory, so Tapflow can write it. */
export async function prepareReportDir(junit: string): Promise<void> {
  try {
    await mkdir(dirname(junit), { recursive: true });
  } catch {
    refuse('The directory of the JUnit report cannot be created.');
  }
}
