import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, type LoadedConfig, matchFlows } from '@flowctl/core';
import {
  flowNameOf,
  JunitParseError,
  readJunit,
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
import {
  CancelledError,
  raceAbort,
  stopOnSignals,
  tell,
} from './mobile-signals.js';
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
  if (
    values.build !== undefined &&
    (values.label !== undefined || values.status !== undefined)
  )
    throw new ConfigError(
      '--label and --status only apply with --upload; a build that is already on the relay keeps its own',
    );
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
 * The expected flows of a run, one entry per matched flow file.
 *
 * @remarks Tapflow reports each testcase with `classname` = the flow path as it was passed (read in the 0.37.0 source,
 *   verified here only against a fake). When every testcase of the report carries a `classname`, each flow is
 *   expected by its path alone: a testcase named by the flow's YAML `name:` (which flowctl never reads) can then never
 *   stand in for another flow, even after a retry. Only a report without `classname` falls back to the file name as an
 *   alias, and then only for a name that no other matched flow shares (`login.yaml` and `login.yml` or `a/login.yaml`
 *   and `b/login.yaml` are expected by path alone). A report that names flows differently gives a false `error`,
 *   never a false pass.
 */
export function expectedOf(
  flows: string[],
  xml?: string,
): (string | string[])[] {
  const state = readJunit(xml);
  const byPath =
    state.available &&
    state.flows.length > 0 &&
    state.flows.every((f) => f.classname !== undefined);
  const counts = new Map<string, number>();
  for (const f of flows)
    counts.set(flowNameOf(f), (counts.get(flowNameOf(f)) ?? 0) + 1);
  return flows.map((f) =>
    byPath || (counts.get(flowNameOf(f)) ?? 0) > 1 ? [f] : [flowNameOf(f), f],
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
    expectedFlows: expectedOf(flows, report.xml),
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
    tell(
      process.stderr,
      `flowctl: build ${terminalSafe(id, 40, true)} was uploaded; rerun with: flowctl mobile run --build ${terminalSafe(id, 40, true)}\n`,
    );
};

/**
 * `flowctl mobile run`: runs the configured Tapflow flows on the granted relay and device and prints the verdict.
 *
 * @remarks The verdict is Tapflow's exit code and JUnit report and nothing else (ADR 0051 decision 7). Flows are the
 *   `tapflow.flows` globs expanded by `matchFlows`, and every one must have its own passed testcase. The report
 *   directory is a fresh `mkdtemp` directory under the system temp directory, removed afterwards unless `--artifacts`
 *   keeps it (then its path is printed). SIGINT, SIGTERM, SIGHUP, SIGQUIT and SIGUSR2 are handled from before the upload until the
 *   directory is removed: the first stops the upload or the run and ends it `cancelled` (exit 2), later ones are
 *   ignored. Writes to a closed terminal never skip the cleanup. SIGKILL of flowctl itself cannot be handled.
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
  const say = (text: string): void => {
    try {
      write(text);
    } catch {
      return;
    }
  };
  const stop = stopOnSignals();
  let uploaded: string | undefined;
  try {
    let buildId = values.build ?? '';
    if (values.upload) {
      stop.phase('upload');
      try {
        buildId = await raceAbort(
          stop.signal,
          uploadConfigured(target, values, deps, stop.signal),
        );
      } catch (e) {
        if (!(e instanceof CancelledError) && !stop.signal.aborted) throw e;
        say('mobile run: cancelled (stopped during the upload)\n');
        tell(
          process.stderr,
          'flowctl: upload was cancelled; a build may exist on the relay\n',
        );
        return 2;
      }
      uploaded = buildId;
      stop.phase('setup');
    }
    const reportDir = await failClosed(target.token, 'report directory', () =>
      realpath(tmpdir()).then((t) => mkdtemp(join(t, 'flowctl-tapflow-'))),
    );
    const keep = values.artifacts;
    let code: number;
    try {
      stop.phase('run');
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
      stop.phase('cleanup');
      say(done.text);
      code = done.code;
    } finally {
      stop.phase('cleanup');
      if (!keep)
        await rm(reportDir, { recursive: true, force: true }).catch(() => {
          tell(
            process.stderr,
            `flowctl: warning: could not remove ${terminalSafe(reportDir, 300, true)}\n`,
          );
        });
    }
    if (stop.signal.aborted && code !== 2) {
      say(
        'mobile run: result overridden: stop signal received; exit 2 (the summary above is not the outcome)\n',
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
