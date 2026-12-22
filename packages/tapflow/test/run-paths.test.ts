import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFlows, TapflowRunError, type ChildLike } from '../src/index.js';
import { base, FakeChild } from './fake-child.js';

let root = '';
let dir = '';
let outside = '';
let spawned = 0;
const spawnImpl = (): ChildLike => {
  spawned += 1;
  return new FakeChild() as unknown as ChildLike;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tapflow-paths-'));
  dir = join(root, 'report');
  outside = join(root, 'outside');
  await mkdir(dir);
  await mkdir(outside);
  spawned = 0;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const refused = async (patch: Record<string, string>): Promise<void> => {
  await expect(
    runFlows({ ...base, reportDir: dir, spawnImpl, ...patch }),
  ).rejects.toBeInstanceOf(TapflowRunError);
  expect(spawned).toBe(0);
};

describe('report path containment', () => {
  it('refuses paths that leave the report directory or are not reports', async () => {
    const victim = join(outside, 'victim.xml');
    await writeFile(victim, 'keep me');
    await refused({ junitPath: '../../x.xml' });
    await refused({ junitPath: victim });
    await refused({ junitPath: '../outside/victim.xml' });
    await refused({ junitPath: 'package.json' });
    await refused({ junitPath: '.git/config' });
    await refused({ junitPath: '.' });
    expect(existsSync(victim)).toBe(true);
  });

  it('refuses a symlinked report and never deletes what it points to', async () => {
    const victim = join(outside, 'victim.xml');
    await writeFile(victim, 'keep me');
    await symlink(victim, join(dir, 'link.xml'));
    await refused({ junitPath: 'link.xml' });
    expect(existsSync(victim)).toBe(true);
  });

  it('refuses a symlinked parent directory', async () => {
    const victim = join(outside, 'victim.xml');
    await writeFile(victim, 'keep me');
    await symlink(outside, join(dir, 'sub'));
    await refused({ junitPath: 'sub/victim.xml' });
    expect(existsSync(victim)).toBe(true);
  });

  it('refuses a directory named like a report', async () => {
    await mkdir(join(dir, 'x.xml'));
    await refused({ junitPath: 'x.xml' });
  });

  it('refuses an artifacts directory outside, a link or a file', async () => {
    await refused({ junitPath: 'r.xml', artifactsDir: '../outside' });
    await refused({ junitPath: 'r.xml', artifactsDir: outside });
    await symlink(outside, join(dir, 'art'));
    await refused({ junitPath: 'r.xml', artifactsDir: 'art' });
    await writeFile(join(dir, 'file'), 'x');
    await refused({ junitPath: 'r.xml', artifactsDir: 'file' });
  });

  it('refuses a report directory that does not exist', async () => {
    await refused({ junitPath: 'r.xml', reportDir: join(root, 'nope') });
  });

  it('accepts an absolute path inside the report directory and a nested one', async () => {
    const run = runFlows({
      ...base,
      reportDir: dir,
      junitPath: join(dir, 'a', 'r.xml'),
      artifactsDir: 'art',
      spawnImpl: () => {
        spawned += 1;
        const child = new FakeChild();
        queueMicrotask(() => child.end(0));
        return child as unknown as ChildLike;
      },
    });
    expect((await run).outcome).toBe('passed');
    expect(spawned).toBe(1);
  });
});

describe('platform', () => {
  it('refuses Windows for run and upload', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      await expect(runFlows({ ...base, spawnImpl })).rejects.toMatchObject({
        kind: 'unsupported_platform',
      });
    } finally {
      if (original !== undefined)
        Object.defineProperty(process, 'platform', original);
    }
  });
});
