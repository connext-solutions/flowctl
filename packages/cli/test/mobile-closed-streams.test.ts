import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  fakeTapflow,
  mobileProject,
  recordOf,
  type Relay,
  startRelay,
  TOKEN,
} from './mobile-helpers.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const dist = (...p: string[]) =>
  pathToFileURL(join(ROOT, 'packages', ...p)).href;

const DRIVER = `import { TrustStore } from '${dist('core', 'dist', 'trust', 'store.js')}';
import { runCli } from '${dist('cli', 'dist', 'main.js')}';
const job = JSON.parse(process.env.FLOWCTL_TEST_JOB);
runCli(job.argv, { openStore: () => TrustStore.open(job.store), env: job.env }).then(
  (code) => { process.exitCode = code; },
  (e) => { process.stderr.write('flowctl: internal error: ' + String(e) + '\\n'); process.exitCode = 2; },
);
`;

let relay: Relay;
let tmp: string;
const children: ChildProcess[] = [];

/**
 * Builds first, so the driver runs the current source. No other vitest file reads a package dist folder (they use the
 * source aliases of `vitest.config.ts`), so this incremental `tsc -b` cannot race one; the compiler output is part
 * of the failure when it does not build.
 */
beforeAll(() => {
  const built = spawnSync('npx', ['tsc', '-b'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180_000,
  });
  if (built.status !== 0)
    throw new Error(
      `tsc -b failed (${built.status ?? built.signal}):\n${built.stdout}${built.stderr}`,
    );
}, 200_000);
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-closed-'));
  writeFileSync(join(tmp, 'driver.mjs'), DRIVER);
});
afterEach(async () => {
  for (const c of children.splice(0))
    if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !ok(); i++) await sleep(25);
  expect(ok()).toBe(true);
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

type Sink = 'closed' | 'file';

/** Runs the CLI in its own process; a `closed` stream is a pipe whose reader is already gone. */
function launch(
  p: ReturnType<typeof mobileProject>,
  argv: string[],
  sinks: { out: Sink; err: Sink },
  path: string,
): {
  child: ChildProcess;
  exit: Promise<number | null>;
  outFile: string;
  errFile: string;
} {
  const outFile = join(tmp, 'out.txt');
  const errFile = join(tmp, 'err.txt');
  const fds = [openSync(outFile, 'w'), openSync(errFile, 'w')];
  const child = spawn(process.execPath, [join(tmp, 'driver.mjs')], {
    stdio: [
      'ignore',
      sinks.out === 'file' ? (fds[0] ?? 'ignore') : 'pipe',
      sinks.err === 'file' ? (fds[1] ?? 'ignore') : 'pipe',
    ],
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: tmp,
      FLOWCTL_TEST_JOB: JSON.stringify({
        argv: [...argv, '--config', p.file],
        store: p.store.dir,
        env: { PATH: path, TAPFLOW_TOKEN: TOKEN },
      }),
    },
  });
  children.push(child);
  if (sinks.out === 'closed') child.stdout?.destroy();
  if (sinks.err === 'closed') child.stderr?.destroy();
  for (const fd of fds) closeSync(fd);
  const exit = new Promise<number | null>((ok) =>
    child.on('close', (c) => ok(c)),
  );
  return { child, exit, outFile, errFile };
}

const noCrash = (file: string): void => {
  const text = readFileSync(file, 'utf8');
  expect(text).not.toMatch(/EPIPE|Unhandled|\n\s+at /);
};
const leftovers = (): string[] =>
  readdirSync(tmp).filter((f) => f.startsWith('flowctl-tapflow-'));

describe('a real flowctl process whose terminal closes while it is stopped', () => {
  it.each([
    ['stdout closed', { out: 'closed', err: 'file' }],
    ['stderr closed', { out: 'file', err: 'closed' }],
    ['both closed', { out: 'closed', err: 'closed' }],
  ] as const)(
    'SIGHUP during the upload with %s exits 2 without a stack trace',
    async (_label, sinks) => {
      await relay.close();
      relay = await startRelay({ status: 201, body: '{}', hang: true });
      const fake = fakeTapflow({ hang: true });
      const run = launch(
        mobileProject(relay.url),
        ['mobile', 'run', '--upload'],
        sinks,
        fake.dir,
      );
      await until(() => relay.hits.count === 1);
      run.child.kill('SIGHUP');
      expect(await run.exit).toBe(2);
      if (sinks.out === 'file') noCrash(run.outFile);
      if (sinks.err === 'file') noCrash(run.errFile);
      expect(existsSync(join(fake.dir, 'record.json'))).toBe(false);
      expect(leftovers()).toEqual([]);
    },
    40_000,
  );

  it.each([
    ['stderr closed', { out: 'file', err: 'closed' }],
    ['both closed', { out: 'closed', err: 'closed' }],
  ] as const)(
    'upload ok, then SIGHUP during the run with %s: tapflow dead, directory removed, exit 2',
    async (_label, sinks) => {
      const fake = fakeTapflow({ hang: true });
      const run = launch(
        mobileProject(relay.url),
        ['mobile', 'run', '--upload'],
        sinks,
        fake.dir,
      );
      await until(() => existsSync(join(fake.dir, 'record.json')));
      const pid = recordOf(fake.dir).pid;
      run.child.kill('SIGHUP');
      expect(await run.exit).toBe(2);
      if (sinks.out === 'file') noCrash(run.outFile);
      expect(alive(pid)).toBe(false);
      expect(leftovers()).toEqual([]);
    },
    40_000,
  );

  it('--artifacts cancelled with stdout closed exits 2 without a stack trace and keeps the directory', async () => {
    const fake = fakeTapflow({ hang: true });
    const run = launch(
      mobileProject(relay.url),
      ['mobile', 'run', '--build', '9', '--artifacts'],
      { out: 'closed', err: 'file' },
      fake.dir,
    );
    await until(() => existsSync(join(fake.dir, 'record.json')));
    run.child.kill('SIGHUP');
    expect(await run.exit).toBe(2);
    noCrash(run.errFile);
    expect(leftovers()).toHaveLength(1);
  }, 40_000);
});
