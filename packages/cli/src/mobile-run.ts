import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, type LoadedConfig, matchFlows } from '@flowctl/core';
import {
  childEnv,
  flowNameOf,
  JunitParseError,
  readJunitFile,
  runFlows,
  summarize,
} from '@flowctl/tapflow';
import type { Values } from './argv.js';
import type { CliDeps } from './deps.js';
import { exitCodeOf, formatMobileRun } from './mobile-format.js';
import {
  failClosed,
  type MobileTarget,
  mobileSettings,
  mobileToken,
  timeoutMs,
  wholeBuildId,
} from './mobile-target.js';
import { uploadConfigured } from './mobile-upload.js';
import { terminalSafe } from './summary.js';

/** The seconds a run may take when `--timeout` is left out. */
const RUN_SECONDS = 1800;

/**
 * Checks of `mobile run` that need no config, store or file: exactly one of `--build` and `--upload`, and the timeout.
 *
 * @throws {ConfigError} for each refusal.
 */
export function checkRunOptions(values: Values): void {
  if (values.build !== undefined && values.upload)
    throw new ConfigError('--build and --upload cannot be used together');
  if (values.build === undefined && !values.upload)
    throw new ConfigError(
      'mobile run needs --build <id> (a build already on the relay) or --upload (upload the configured build first)',
    );
  if (values.build !== undefined) wholeBuildId(values.build, '--build');
  timeoutMs(values.timeout, RUN_SECONDS);
}

/** The report file's text, `undefined` when there is none, and why when it could not be read. */
async function readReport(
  path: string,
): Promise<{ xml?: string; problem?: string }> {
  try {
    const xml = await readJunitFile(path);
    return xml === undefined ? {} : { xml };
  } catch (e) {
    if (e instanceof JunitParseError) return { problem: e.message };
    return { problem: 'The JUnit report cannot be read.' };
  }
}

/** Starts `tapflow` for `flows` in a fresh `reportDir`, aborts it on SIGINT or SIGTERM, and prints the summary. */
async function execute(
  target: MobileTarget,
  flows: string[],
  buildId: string,
  reportDir: string,
  o: { values: Values; deps: CliDeps; uploaded: boolean; keep: boolean },
): Promise<{ code: number; text: string }> {
  const { res, token } = target;
  const control = new AbortController();
  const stop = (): void => control.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const result = await runFlows({
      relayUrl: res.relayUrl,
      token,
      device: res.device,
      buildId,
      flows,
      flowsRoot: res.root,
      cwd: res.root,
      reportDir,
      junitPath: 'junit.xml',
      artifactsDir: 'artifacts',
      timeoutMs: timeoutMs(o.values.timeout, RUN_SECONDS),
      env: childEnv(o.deps.env ?? {}),
      signal: control.signal,
      ...(o.values['no-record'] ? { record: false } : {}),
      ...(o.deps.tapflowBin === undefined
        ? {}
        : { tapflowBin: o.deps.tapflowBin }),
    });
    const report = await readReport(result.junitPath);
    const summary = summarize(result, report.xml, {
      expectedFlows: flows.map((f) => [flowNameOf(f), f]),
    });
    return {
      code: exitCodeOf(summary.verdict),
      text: formatMobileRun(summary, result, {
        ...(o.uploaded ? { buildId } : {}),
        ...(o.keep ? { kept: reportDir } : {}),
        ...(report.problem === undefined
          ? {}
          : { reportProblem: report.problem }),
      }),
    };
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

/**
 * `flowctl mobile run`: runs the configured Tapflow flows on the granted relay and device and prints the verdict.
 *
 * @remarks The verdict is Tapflow's exit code and JUnit report and nothing else (ADR 0051 decision 7). Flows are the
 *   `tapflow.flows` globs expanded by `matchFlows`, and every one must have its own passed testcase. The report
 *   directory is a fresh `mkdtemp` directory under the system temp directory, removed afterwards unless `--artifacts`
 *   keeps it (then its path is printed). A SIGINT or SIGTERM aborts the run and ends it `cancelled`, exit 2.
 * @returns 0 passed, 1 failed, 2 error or cancelled.
 * @throws {ConfigError} when no flows are configured, a glob matches nothing, or a step cannot be done.
 */
export async function mobileRun(
  cfg: LoadedConfig,
  values: Values,
  deps: CliDeps,
  write: (text: string) => void,
): Promise<number> {
  const res = mobileSettings(cfg, values);
  if (res.flows.length === 0)
    throw new ConfigError('no flows configured: set tapflow.flows');
  const flows = matchFlows(res.root, res.flows);
  const target = { res, token: mobileToken(res, deps) };
  const buildId = values.upload
    ? await uploadConfigured(target, values)
    : (values.build ?? '');
  const reportDir = await failClosed(target.token, 'report directory', () =>
    realpath(tmpdir()).then((t) => mkdtemp(join(t, 'flowctl-tapflow-'))),
  );
  const keep = values.artifacts;
  try {
    const done = await failClosed(target.token, 'mobile run', () =>
      execute(target, flows, buildId, reportDir, {
        values,
        deps,
        uploaded: values.upload,
        keep,
      }),
    );
    write(done.text);
    return done.code;
  } finally {
    if (!keep)
      await rm(reportDir, { recursive: true, force: true }).catch(() => {
        process.stderr.write(
          `flowctl: warning: could not remove ${terminalSafe(reportDir, 300, true)}\n`,
        );
      });
  }
}
