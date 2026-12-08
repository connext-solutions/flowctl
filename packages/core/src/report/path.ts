import { existsSync, readFileSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import type { LoadedConfig } from '../config.js';
import {
  assertNotSymlink,
  ConfigError,
  ensureDirInside,
  writeFileNoFollow,
} from '../foundation/index.js';
import { refuseReservedOut } from '../observe/index.js';
import type { ReplaySummary } from '../result.js';
import { formatJunit } from './junit.js';
import { formatSarif } from './sarif.js';

/** The report formats `flowctl replay --report` writes. */
export const REPORT_FORMATS = ['sarif', 'junit'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

const EXTENSIONS: Record<ReportFormat, string[]> = {
  sarif: ['.sarif', '.sarif.json'],
  junit: ['.xml'],
};

const MARKERS: Record<ReportFormat, string> = {
  sarif: '"name": "flowctl"',
  junit: '<testsuites name="flowctl"',
};

/** The summary as a report of `format`. */
export function formatReport(
  format: ReportFormat,
  summary: ReplaySummary,
): string {
  return format === 'sarif' ? formatSarif(summary) : formatJunit(summary);
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(resolve(root), path);
  return !rel.startsWith('..') && !isAbsolute(rel);
};

/**
 * The absolute path `file` names for a report of `format`, its directory created: checked before a replay starts,
 * so a bad `--report-file` costs no run.
 *
 * @remarks The path must stay inside the flows directory or `cwd` (no `..`, no symlinked directory on the way),
 *   end in `.sarif` or `.sarif.json` (SARIF) or `.xml` (JUnit), not be a symlink, and not be under `.auth`, `.git`
 *   or the runs directory. An existing file is replaced only when it is an earlier flowctl report of the same
 *   format, so a mistyped path never overwrites a project file.
 * @throws {ConfigError} for any path these rules refuse.
 * @see docs/adr/0047-replay-report-formats.md
 */
export function reportPath(
  cfg: LoadedConfig,
  format: ReportFormat,
  file: string,
  cwd: string = process.cwd(),
): string {
  const target = resolve(cwd, file);
  const wanted = EXTENSIONS[format];
  if (!wanted.some((e) => target.endsWith(e)))
    throw new ConfigError(
      `--report-file for ${format} must end in ${wanted.join(' or ')}, not ${file}`,
    );
  const root = inside(cfg.flowsPath, target)
    ? cfg.flowsPath
    : inside(cwd, target)
      ? cwd
      : undefined;
  if (root === undefined)
    throw new ConfigError(
      `--report-file ${file} is not inside ${cwd} or ${cfg.flowsPath}`,
    );
  if (root === cfg.flowsPath)
    refuseReservedOut(cfg, target, file, '--report-file');
  const path = join(ensureDirInside(dirname(target), root), basename(target));
  assertNotSymlink(path);
  if (existsSync(path) && !readFileSync(path, 'utf8').includes(MARKERS[format]))
    throw new ConfigError(
      `--report-file ${file} exists and is not a flowctl report; choose a new file name`,
    );
  return path;
}

/**
 * Writes the report of `summary` to the {@link reportPath} of `file` and returns that path. Written through a
 * temporary file and a rename.
 *
 * @throws {ConfigError} as {@link reportPath}.
 */
export function writeReport(
  cfg: LoadedConfig,
  format: ReportFormat,
  summary: ReplaySummary,
  file: string,
  cwd: string = process.cwd(),
): string {
  const path = reportPath(cfg, format, file, cwd);
  writeFileNoFollow(path, formatReport(format, summary));
  return path;
}
