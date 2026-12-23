import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, type LoadedConfig, matchFlows } from '@flowctl/core';
import {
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
import { launcherFor, type Launcher } from './mobile-bin.js';
import { CancelledError, raceAbort, stopOnSignals } from './mobile-signals.js';
import { checkLabelStatus, uploadConfigured } from './mobile-upload.js';
import { terminalSafe } from './summary.js';

/** The seconds a run may take when `--timeout` is left out. */
export const RUN_SECONDS = 1800;

/**
 * Checks of `mobile run` that need no config, store or file: exactly one of `--build` and `--upload`, and the timeout.
 *
 * @throws {ConfigError} for each refusal.
 */
export function checkRunOptions(values: Values): void {
  checkLabelStatus(values);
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

/**
 * The expected flows of a run: each flow by its file name and its absolute path, so a testcase may carry either. A
 * file name that two matched flows share cannot tell them apart, so those flows are expected by path alone (a
 * retried testcase of one cannot stand in for the other).
 */
export function expectedOf(flows: string[]): (string | string[])[] {
  const counts = new Map<string, number>();
  for (const f of flows)
    counts.set(flowNameOf(f), (counts.get(flowNameOf(f)) ?? 0) + 1);
  return flows.map((f) =>
    (counts.get(flowNameOf(f)) ?? 0) > 1 ? [f] : [flowNameOf(f), f],
  );
}

/** Starts `tapflow` for `flows` in a fresh `reportDir` and prints the summary; `signal` stops it. */
async function execute(
  target: MobileTarget,
  flows: string[],
  buildId: string,
  reportDir: string,
  o: {
    values: Values;
    deps: CliDeps;
    launcher: Launcher;
    signal: AbortSignal;
    uploaded: boolean;
    keep: boolean;
  },
): Promise<{ code: number; text: string }> {
  const { res, token } = target;
  const start = o.deps.runFlows ?? runFlows;
  const result = await start({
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
    env: o.launcher.env,
    signal: o.signal,
    ...(o.values['no-record'] ? { record: false } : {}),
    ...(o.launcher.bin === undefined ? {} : { tapflowBin: o.launcher.bin }),
  });
  const report = await readReport(result.junitPath);
  const summary = summarize(result, report.xml, {
    expectedFlows: expectedOf(flows),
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
}

/** Tells where an uploaded build is, when the run after it did not finish with a verdict of its own. */
const reportUploaded = (id: string | undefined): void => {
  if (id !== undefined)
    process.stderr.write(
      `flowctl: build ${terminalSafe(id, 40, true)} was uploaded; rerun with: flowctl mobile run --build ${terminalSafe(id, 40, true)}\n`,
    );
};

/**
 * `flowctl mobile run`: runs the configured Tapflow flows on the granted relay and device and prints the verdict.
 *
 * @remarks The verdict is Tapflow's exit code and JUnit report and nothing else (ADR 0051 decision 7). Flows are the
 *   `tapflow.flows` globs expanded by `matchFlows`, and every one must have its own passed testcase. The report
 *   directory is a fresh `mkdtemp` directory under the system temp directory, removed afterwards unless `--artifacts`
 *   keeps it (then its path is printed). SIGINT, SIGTERM and SIGHUP are handled from before the upload until the
 *   directory is removed: the first stops the upload or the run and ends it `cancelled` (exit 2), later ones are
 *   ignored. SIGKILL of flowctl itself cannot be handled.
 * @returns 0 passed, 1 failed, 2 error or cancelled.
 * @throws {ConfigError} when no flows are configured, a glob matches nothing, `tapflow` cannot be found, or a step
 *   cannot be done.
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
  const launcher = launcherFor(deps, res.root);
  const stop = stopOnSignals();
  let uploaded: string | undefined;
  try {
    let buildId = values.build ?? '';
    if (values.upload) {
      try {
        buildId = await raceAbort(
          stop.signal,
          uploadConfigured(target, values, deps, stop.signal),
        );
      } catch (e) {
        if (!(e instanceof CancelledError) && !stop.signal.aborted) throw e;
        write('mobile run: cancelled (stopped during the upload)\n');
        return 2;
      }
      uploaded = buildId;
    }
    const reportDir = await failClosed(target.token, 'report directory', () =>
      realpath(tmpdir()).then((t) => mkdtemp(join(t, 'flowctl-tapflow-'))),
    );
    const keep = values.artifacts;
    let code: number;
    try {
      const done = await failClosed(target.token, 'mobile run', () =>
        execute(target, flows, buildId, reportDir, {
          values,
          deps,
          launcher,
          signal: stop.signal,
          uploaded: values.upload,
          keep,
        }),
      );
      write(done.text);
      code = done.code;
    } finally {
      if (!keep)
        await rm(reportDir, { recursive: true, force: true }).catch(() => {
          process.stderr.write(
            `flowctl: warning: could not remove ${terminalSafe(reportDir, 300, true)}\n`,
          );
        });
    }
    if (stop.signal.aborted && code !== 2) {
      process.stderr.write(
        'flowctl: a stop signal arrived before the run ended; reported as cancelled\n',
      );
      code = 2;
    }
    if (code === 2) reportUploaded(uploaded);
    return code;
  } catch (e) {
    reportUploaded(uploaded);
    throw e;
  } finally {
    stop.dispose();
  }
}
