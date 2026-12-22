import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFlows, TapflowRunError, type ChildLike } from '../src/index.js';
import { base, FakeChild, flowsRoot } from './fake-child.js';

let root = '';
let dir = '';
let outside = '';
let spawned: (readonly string[])[] = [];
const spawnImpl = (_c: string, args: readonly string[]): ChildLike => {
  spawned.push(args);
  const child = new FakeChild();
  queueMicrotask(() => child.end(0));
  return child as unknown as ChildLike;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tapflow-dots-'));
  dir = join(root, 'report');
  outside = join(root, 'outside');
  await mkdir(dir);
  await mkdir(outside);
  spawned = [];
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = (patch: Record<string, unknown>) =>
  runFlows({ ...base, reportDir: dir, spawnImpl, ...patch });
const refused = async (
  patch: Record<string, unknown>,
): Promise<TapflowRunError> => {
  const before = spawned.length;
  const error = await run(patch).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TapflowRunError);
  expect(spawned).toHaveLength(before);
  return error as TapflowRunError;
};

describe('a repository file name cannot be chosen as the report', () => {
  it.each(['pom.xml', 'build.xml', 'AndroidManifest.xml'])(
    'refuses an existing %s that holds data',
    async (name) => {
      await writeFile(join(dir, name), '<project/>');
      const error = await refused({ junitPath: name });
      expect(error.message).toMatch(/dedicated, empty reportDir/);
    },
  );

  it.each([
    '.github/workflows/ci.xml',
    '.husky/pre-commit.xml',
    '.vscode/tasks.xml',
    '.git/x.xml',
    '.GIT/x.xml',
    'a/.hidden/x.xml',
  ])('refuses a dot-leading component in junitPath %s', async (junitPath) => {
    await refused({ junitPath });
  });

  it.each(['.g\u200cit/x.xml', '.git /x.xml', '.git./x.xml'])(
    'refuses the look-alike %j',
    async (junitPath) => {
      await refused({ junitPath });
    },
  );

  it('refuses a dot-leading artifactsDir and a non-empty one, and accepts a new or empty one', async () => {
    await mkdir(join(dir, '.github'));
    await refused({ junitPath: 'r.xml', artifactsDir: '.github' });
    await mkdir(join(dir, 'full'));
    await writeFile(join(dir, 'full', 'x.png'), 'x');
    const error = await refused({ junitPath: 'r.xml', artifactsDir: 'full' });
    expect(error.message).toMatch(/not empty/);
    await mkdir(join(dir, 'empty'));
    await run({ junitPath: 'r.xml', artifactsDir: 'empty' });
    await run({ junitPath: 'r2.xml', artifactsDir: 'brand-new' });
    expect(spawned).toHaveLength(2);
  });

  it('accepts a name that merely ends in .git or has a dot inside', async () => {
    await run({ junitPath: 'foo.git/x.xml', artifactsDir: 'shots.v2' });
    expect(spawned).toHaveLength(1);
  });

  it('allows a zero-size leftover report and refuses one with data', async () => {
    await writeFile(join(dir, 'a.xml'), '');
    await run({ junitPath: 'a.xml' });
    await writeFile(join(dir, 'b.xml'), 'x');
    await refused({ junitPath: 'b.xml' });
  });
});

describe('overlap and the report directory', () => {
  it('compares case-insensitively and explains that Tapflow may clear the directory', async () => {
    const error = await refused({ junitPath: 'A/x.xml', artifactsDir: 'a' });
    expect(error.message).toMatch(/clear/);
    await refused({ junitPath: 'out/r.xml', artifactsDir: 'out' });
  });

  it('requires a reportDir and a flowsRoot', async () => {
    const error = await refused({ reportDir: undefined });
    expect(error.message).toMatch(/dedicated/);
    await refused({ flowsRoot: undefined });
    await refused({ reportDir: 'relative/dir' });
  });

  it('follows a symbolic link given as reportDir once and returns real paths', async () => {
    const link = join(root, 'link');
    await symlink(dir, link);
    const result = await run({ reportDir: link, junitPath: 'r.xml' });
    expect(result.junitPath).toBe(join(await realpath(dir), 'r.xml'));
    const absolute = await run({
      reportDir: link,
      junitPath: join(link, 'r2.xml'),
    });
    expect(absolute.junitPath).toBe(join(await realpath(dir), 'r2.xml'));
  });
});

describe('flow files are confined to flowsRoot', () => {
  it.each([
    '/home/runner/.aws/credentials.yaml',
    '../../x.yaml',
    '../outside.yaml',
    'flows/login.txt',
    '.hidden/x.yaml',
    'flows/missing.yaml',
    '-x.yaml',
    '',
  ])('refuses %j', async (flow) => {
    await refused({ flows: [flow] });
  });

  it('refuses a symbolic link in the parent and a link as the file', async () => {
    await writeFile(join(outside, 'evil.yaml'), 'x');
    await symlink(outside, join(root, 'flows-link'));
    const rootWithLink = await mkdtemp(join(tmpdir(), 'tapflow-fr-'));
    try {
      await symlink(outside, join(rootWithLink, 'dir'));
      await symlink(join(outside, 'evil.yaml'), join(rootWithLink, 'f.yaml'));
      await refused({ flowsRoot: rootWithLink, flows: ['dir/evil.yaml'] });
      await refused({ flowsRoot: rootWithLink, flows: ['f.yaml'] });
    } finally {
      await rm(rootWithLink, { recursive: true, force: true });
    }
  });

  it('accepts root-relative, ./ and absolute paths and passes absolute real paths to Tapflow', async () => {
    const real = await realpath(flowsRoot);
    await run({
      flows: [
        'flows/login.yaml',
        './flows/pay.yaml',
        join(flowsRoot, 'flows/login.yaml'),
      ],
    });
    const args = spawned[0] ?? [];
    expect(args.slice(-3)).toEqual([
      join(real, 'flows/login.yaml'),
      join(real, 'flows/pay.yaml'),
      join(real, 'flows/login.yaml'),
    ]);
  });
});
