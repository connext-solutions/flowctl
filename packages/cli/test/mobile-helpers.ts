import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  addTapflow,
  loadConfig,
  planTapflow,
  type TrustStore,
} from '@flowctl/core';
import { reopenStore, testOwnerKey, testStore } from '@flowctl/core-testing';
import { afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import type { CliDeps } from '../src/deps.js';
import { runCli } from '../src/main.js';

export const TOKEN = 'tflw_pat_Zk3Qp9Wm7Xc2Vb5N8';

/** A fake Tapflow relay: records each upload and answers like `POST /api/v1/builds`. */
export interface Relay {
  url: string;
  uploads: {
    auth: string | undefined;
    body: string;
    method: string | undefined;
    url: string | undefined;
    contentType: string | undefined;
  }[];
  /** Requests started, answered or not. */
  hits: { count: number; closed: number };
  close: () => Promise<void>;
}

export async function startRelay(
  reply: { status: number; body: string; hang?: boolean } = {
    status: 201,
    body: '{"id":"4711"}',
  },
): Promise<Relay> {
  const uploads: Relay['uploads'] = [];
  const hits = { count: 0, closed: 0 };
  const server: Server = createServer((req, res) => {
    hits.count += 1;
    req.socket.on('close', () => {
      hits.closed += 1;
    });
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (reply.hang === true) return;
      uploads.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        auth: req.headers.authorization,
        body: Buffer.concat(chunks).toString('latin1'),
      });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  const port =
    typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    uploads,
    hits,
    close: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
}

/** What the fake `tapflow` does: it writes `junit` to the path of `--junit=`, prints, then exits or hangs. */
export interface FakeMode {
  exit?: number;
  junit?: string;
  /** One entry per flow file in argv order: `[name or null for the file name, failure message or null]`. */
  cases?: [string | null, string | null][];
  stdout?: string;
  stderr?: string;
  hang?: boolean;
  /** With `hang`: ignores SIGTERM, so only the kill after the grace ends it. */
  ignoreTerm?: boolean;
  /** Leaves a read-only folder with a file in the report directory, so removing it fails. */
  lock?: boolean;
}

const fakeDirs: string[] = [];
const projectDirs: string[] = [];

/** Kills the process group and the process the fake in `dir` recorded, then removes `dir`; touches nothing else. */
function reapFake(dir: string): void {
  try {
    const { pid } = JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8'));
    for (const target of [-pid, pid])
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        continue;
      }
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return;
  }
  rmSync(dir, { recursive: true, force: true });
}

afterEach(() => {
  for (const dir of fakeDirs.splice(0)) reapFake(dir);
  for (const dir of projectDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/**
 * Writes an executable `tapflow` stand-in that records its argv, cwd and environment in `record.json`. */
export function fakeTapflow(mode: FakeMode): { bin: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'flowctl-faketf-'));
  fakeDirs.push(dir);
  writeFileSync(join(dir, 'mode.json'), JSON.stringify(mode));
  const bin = join(dir, 'tapflow');
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('node:fs');
const mode = JSON.parse(fs.readFileSync(__dirname + '/mode.json', 'utf8'));
const arg = (n) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a && a.slice(n.length + 3); };
fs.writeFileSync(__dirname + '/record.json', JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), token: process.env.TAPFLOW_TOKEN ?? null, env: Object.keys(process.env), cwd: process.cwd(), path: process.env.PATH ?? null }));
const junit = arg('junit');
const flows = process.argv.slice(2).filter((x) => /\\.ya?ml$/.test(x));
const esc = (t) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
if (mode.cases && junit) fs.writeFileSync(junit, '<testsuites><testsuite tests="' + mode.cases.length + '">' + mode.cases.map(([n, f], i) => { const file = flows[i]; const name = n ?? file.slice(file.lastIndexOf('/') + 1).replace(/\\.ya?ml$/, ''); return '<testcase name="' + esc(name) + '" classname="' + esc(file) + '">' + (f === null ? '' : '<failure message="' + esc(f) + '"/>') + '</testcase>'; }).join('') + '</testsuite></testsuites>');
else if (mode.junit !== undefined && junit) fs.writeFileSync(junit, mode.junit.replace(/\\{\\{flow:([^}]*)\\}\\}/g, (_m, n) => flows.find((f) => f.slice(f.lastIndexOf('/') + 1).replace(/\\.ya?ml$/, '') === n) ?? n));
const art = arg('artifacts');
if (art) { fs.mkdirSync(art, { recursive: true }); fs.writeFileSync(art + '/shot.png', 'x'); }
if (mode.stdout) process.stdout.write(mode.stdout.replaceAll('$TOKEN', process.env.TAPFLOW_TOKEN ?? ''));
if (mode.lock && art) { fs.mkdirSync(art + '/locked'); fs.writeFileSync(art + '/locked/f', 'x'); fs.chmodSync(art + '/locked', 0o555); }
if (mode.stderr) process.stderr.write(mode.stderr);
const ppid = process.ppid; setInterval(() => { if (process.ppid !== ppid) process.exit(0); }, 500).unref(); setTimeout(() => process.exit(0), 120000).unref();
if (mode.hang) { process.on('SIGTERM', () => { if (!mode.ignoreTerm) process.exit(143); }); setInterval(() => {}, 1000); }
else process.exit(mode.exit ?? 0);
`,
  );
  chmodSync(bin, 0o755);
  return { bin, dir };
}

interface ChildRecord {
  pid: number;
  argv: string[];
  token: string | null;
  env: string[];
  cwd: string;
  path: string | null;
}

/** What the fake `tapflow` saw: its argv, the token variable, the names of its environment and its directory. */
export const recordOf = (dir: string): ChildRecord =>
  JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8'));

/** A JUnit report with one testcase per `[name, failure message?]`. */
export const junit = (cases: [string, string?][]): string =>
  `<testsuite tests="${cases.length}">${cases
    .map(([n, f]) =>
      f === undefined
        ? `<testcase name="${n}" classname="{{flow:${n}}}"/>`
        : `<testcase name="${n}" classname="{{flow:${n}}}"><failure message="${f}"/></testcase>`,
    )
    .join('')}</testsuite>`;

export interface Project {
  root: string;
  file: string;
  store: TrustStore;
}

/**
 * A project with a build file, two flow files, a config with a `tapflow` block and a store that granted `relay` for
 * `local` (and, with `grantStaging`, for `staging`).
 */
export function mobileProject(
  relayUrl: string,
  o: {
    tapflow?: Record<string, unknown> | null;
    grant?: boolean;
    envs?: string[];
  } = {},
): Project {
  const root = mkdtempSync(join(tmpdir(), 'flowctl-mobile-'));
  mkdirSync(join(root, '.flows'));
  mkdirSync(join(root, 'app'));
  mkdirSync(join(root, 'mobile'));
  writeFileSync(join(root, 'app', 'App.app.zip'), 'PK-not-really-a-zip');
  for (const n of ['login', 'pay'])
    writeFileSync(join(root, 'mobile', `${n}.yaml`), 'steps: []\n');
  const raw = {
    defaultEnv: 'local',
    envs: {
      local: { baseUrl: 'http://127.0.0.1:9' },
      staging: { baseUrl: 'http://127.0.0.1:8' },
    },
    profiles: { manager: {} },
    ...(o.tapflow === null
      ? {}
      : {
          tapflow: {
            relayUrl,
            tokenEnv: 'TAPFLOW_TOKEN',
            device: 'iPhone 15',
            build: { path: 'app/App.app.zip', platform: 'ios' },
            flows: ['mobile/*.yaml'],
            allowedEnvs: o.envs ?? ['local', 'staging'],
            ...o.tapflow,
          },
        }),
  };
  const file = join(root, 'flowctl.config.yaml');
  writeFileSync(file, stringify(raw));
  let store = testStore(loadConfig(file));
  if (o.grant !== false) {
    const add = { env: 'local', relay: relayUrl, tokenEnv: 'TAPFLOW_TOKEN' };
    addTapflow(store, testOwnerKey(), add, planTapflow(store, add).after);
    store = reopenStore(store);
  }
  projectDirs.push(root, dirname(store.dir));
  return { root, file, store };
}

/** Runs the CLI against `p`, capturing stdout and stderr; `env` is what the command may read. */
export async function run(
  p: Project,
  argv: string[],
  deps: {
    env?: Record<string, string | undefined>;
    tapflowBin?: string;
    tmpdir?: string;
    seams?: Partial<CliDeps>;
  } = {},
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const o = vi.spyOn(process.stdout, 'write').mockImplementation((c) => {
    out.push(String(c));
    return true;
  });
  const e = vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
    err.push(String(c));
    return true;
  });
  const oldTmp = process.env.TMPDIR;
  if (deps.tmpdir !== undefined) process.env.TMPDIR = deps.tmpdir;
  try {
    const code = await runCli([...argv, '--config', p.file], {
      openStore: () => p.store,
      env: { PATH: process.env.PATH, TAPFLOW_TOKEN: TOKEN, ...deps.env },
      ...(deps.tapflowBin === undefined ? {} : { tapflowBin: deps.tapflowBin }),
      ...deps.seams,
    });
    return { code, out: out.join(''), err: err.join('') };
  } finally {
    if (deps.tmpdir !== undefined) {
      if (oldTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = oldTmp;
    }
    o.mockRestore();
    e.mockRestore();
  }
}
