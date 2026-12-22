import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFlows, TapflowRunError, type ChildLike } from '../src/index.js';
import { base, FakeChild } from './fake-child.js';

let root = '';
let flows = '';
let outside = '';
let count = 0;
let spawned: (readonly string[])[] = [];
const spawnImpl = (_c: string, args: readonly string[]): ChildLike => {
  spawned.push(args);
  const child = new FakeChild();
  queueMicrotask(() => child.end(0));
  return child as unknown as ChildLike;
};
const fresh = (): string => join(root, `report${(count += 1)}`);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tapflow-paths-'));
  flows = join(root, 'repo');
  outside = join(root, 'outside');
  for (const dir of [
    'flows',
    '.tapflow/flows',
    '.maestro',
    '.hidden',
    '.git',
    '.git ',
    '.git.',
  ])
    await mkdir(join(flows, dir), { recursive: true });
  for (const file of [
    'flows/login.yaml',
    '.tapflow/flows/login.yaml',
    '.maestro/m.yml',
    '.hidden/x.yaml',
    '.git/x.yaml',
    '.git /x.yaml',
    '.git./x.yaml',
  ])
    await writeFile(join(flows, file), 'steps: []\n');
  await mkdir(outside);
  count = 0;
  spawned = [];
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = (patch: Record<string, unknown>) =>
  runFlows({
    ...base,
    flowsRoot: flows,
    flows: ['flows/login.yaml'],
    reportDir: fresh(),
    spawnImpl,
    ...patch,
  });
const refused = async (
  patch: Record<string, unknown>,
  message: RegExp,
): Promise<void> => {
  const before = spawned.length;
  const error = await run(patch).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TapflowRunError);
  expect((error as TapflowRunError).message).toMatch(message);
  expect(spawned).toHaveLength(before);
};

describe('the report directory is dedicated and fresh', () => {
  it('refuses a directory that holds anything, and leaves its files alone', async () => {
    const dir = join(root, 'repo-like');
    await mkdir(dir);
    await writeFile(join(dir, 'keep.xml'), '');
    await writeFile(join(dir, 'pom.xml'), '<project/>');
    for (const junitPath of ['keep.xml', 'pom.xml', 'new.xml'])
      await refused({ reportDir: dir, junitPath }, /not empty/);
    expect(existsSync(join(dir, 'keep.xml'))).toBe(true);
  });

  it('creates a missing directory whose parent exists and refuses one whose parent is missing', async () => {
    const dir = join(root, 'made');
    await run({ reportDir: dir });
    expect((await stat(dir)).isDirectory()).toBe(true);
    await refused(
      { reportDir: join(root, 'no', 'where') },
      /cannot be created/,
    );
  });

  it('refuses the root, the home directory, a relative path and a file', async () => {
    await writeFile(join(root, 'f'), 'x');
    await refused({ reportDir: '/' }, /not empty|root/);
    await refused({ reportDir: homedir() }, /home directory|not empty/);
    await refused({ reportDir: 'relative/dir' }, /absolute/);
    await refused({ reportDir: join(root, 'f') }, /not a directory/);
  });

  it('is required, with the flows root', async () => {
    await refused({ reportDir: undefined }, /reportDir is required/);
    await refused({ flowsRoot: undefined }, /flowsRoot is required/);
  });

  it('follows a symbolic link given as the report directory once', async () => {
    const real = join(root, 'real');
    await mkdir(real);
    const alias = join(root, 'alias');
    await symlink(real, alias);
    const result = await run({
      reportDir: alias,
      junitPath: join(alias, 'r.xml'),
    });
    expect(result.junitPath).toBe(join(await realpath(real), 'r.xml'));
  });
});

describe('the report and artifact paths', () => {
  it.each([
    ['../x.xml', /inside the report directory/],
    ['/etc/x.xml', /inside the report directory/],
    ['r.txt', /\.xml/],
    ['.github/workflows/ci.xml', /dot/],
    ['.husky/x.xml', /dot/],
    ['a/.hidden/x.xml', /dot/],
    ['.g\u200cit/x.xml', /dot/],
    ['.git /x.xml', /dot/],
  ])('refuses junitPath %j', async (junitPath, message) => {
    await refused({ junitPath }, message);
  });

  it('refuses a dot-leading artifactsDir and accepts names with a dot inside', async () => {
    await refused({ junitPath: 'r.xml', artifactsDir: '.github' }, /dot/);
    await run({ junitPath: 'foo.git/x.xml', artifactsDir: 'shots.v2' });
    expect(spawned).toHaveLength(1);
  });

  it.each([
    ['A/x.xml', 'a'],
    ['r\u0065\u0301/x.xml', 'r\u00e9'],
    ['caf\u00e9/a.xml', 'cafe\u0301'],
    ['a.xml', 'a.xml'],
    ['out/r.xml', 'out'],
  ])(
    'refuses overlapping junit %j and artifacts %j',
    async (junitPath, artifactsDir) => {
      await refused({ junitPath, artifactsDir }, /overlap/);
    },
  );

  it('creates the parent directory of a nested report only after the checks', async () => {
    const reportDir = fresh();
    await run({ reportDir, junitPath: 'out/deep/r.xml' });
    expect(existsSync(join(reportDir, 'out/deep'))).toBe(true);
    const aborted = fresh();
    const result = await run({
      reportDir: aborted,
      junitPath: 'out/r.xml',
      signal: AbortSignal.abort(),
    });
    expect(result).toMatchObject({ outcome: 'cancelled', aborted: true });
    expect(result.junitPath).toBe(join(await realpath(aborted), 'out/r.xml'));
    expect(existsSync(join(aborted, 'out'))).toBe(false);
    expect(spawned).toHaveLength(1);
  });
});

describe('flow files are confined to flowsRoot', () => {
  it.each([
    ['/home/runner/.aws/credentials.yaml', /inside its root/],
    ['../../x.yaml', /inside its root/],
    ['../outside/x.yaml', /inside its root/],
    ['flows/login.txt', /\.yaml or \.yml/],
    ['flows/missing.yaml', /does not exist/],
    ['.git/x.yaml', /\.git/],
    ['.GIT/x.yaml', /\.git/],
    ['.git /x.yaml', /\.git/],
    ['.git./x.yaml', /\.git/],
    ['-x.yaml', /must not start with/],
    ['', /non-empty|\.yaml/],
  ])('refuses %j for the right reason', async (flow, message) => {
    await refused({ flows: [flow] }, message);
  });

  it('refuses a symbolic link in the parent, a link as the file and a hard link', async () => {
    await writeFile(join(outside, 'evil.yaml'), 'x');
    await symlink(outside, join(flows, 'dir'));
    await symlink(join(outside, 'evil.yaml'), join(flows, 'f.yaml'));
    await link(join(flows, 'flows/login.yaml'), join(flows, 'flows/twin.yaml'));
    await refused({ flows: ['dir/evil.yaml'] }, /symbolic link/);
    await refused({ flows: ['f.yaml'] }, /symbolic link/);
    await refused({ flows: ['flows/login.yaml'] }, /hard link/);
  });

  it('accepts dot-leading folders such as .tapflow and .maestro and passes absolute real paths', async () => {
    const real = await realpath(flows);
    await run({
      flows: [
        '.tapflow/flows/login.yaml',
        './.maestro/m.yml',
        join(flows, '.hidden/x.yaml'),
      ],
    });
    expect((spawned[0] ?? []).slice(-3)).toEqual([
      join(real, '.tapflow/flows/login.yaml'),
      join(real, '.maestro/m.yml'),
      join(real, '.hidden/x.yaml'),
    ]);
  });
});
