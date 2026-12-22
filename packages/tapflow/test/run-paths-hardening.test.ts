import {
  link,
  mkdir,
  realpath,
  mkdtemp,
  rm,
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
let dir = '';
let outside = '';
let spawned = 0;
const spawnImpl = (): ChildLike => {
  spawned += 1;
  const child = new FakeChild();
  queueMicrotask(() => child.end(0));
  return child as unknown as ChildLike;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tapflow-harden-'));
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

describe('every component of a report path is inspected', () => {
  it('refuses a dangling intermediate symlink', async () => {
    await symlink(join(outside, 'nonexistent'), join(dir, 'dangle'));
    await refused({ junitPath: 'dangle/x.xml' });
    await refused({ junitPath: 'dangle/a/b/x.xml' });
    await refused({ junitPath: 'ok.xml', artifactsDir: 'dangle/a' });
  });

  it('refuses a symlink to a real directory and a symlink as the last component', async () => {
    await symlink(outside, join(dir, 'link'));
    await refused({ junitPath: 'link/x.xml' });
    await refused({ junitPath: 'ok.xml', artifactsDir: 'link' });
  });

  it('refuses a file in the middle of the path', async () => {
    await writeFile(join(dir, 'file'), 'x');
    await refused({ junitPath: 'file/x.xml' });
  });

  it.each(['.git/hooks/pre-commit.xml', '.GIT/x.xml', 'a/.git/x.xml'])(
    'refuses a .git component in junitPath %s',
    async (junitPath) => {
      await refused({ junitPath });
    },
  );

  it('refuses artifactsDir through .git and does not create it', async () => {
    await mkdir(join(dir, '.git'));
    await refused({ junitPath: 'ok.xml', artifactsDir: '.git/hooks' });
    expect(existsSync(join(dir, '.git', 'hooks'))).toBe(false);
  });

  it.each([
    ['a.xml', 'a.xml'],
    ['a.xml', 'a.xml/shots'],
    ['out/r.xml', 'out'],
  ])(
    'refuses overlapping junit %s and artifacts %s',
    async (junitPath, artifactsDir) => {
      await refused({ junitPath, artifactsDir });
    },
  );

  it('accepts fresh nested paths and returns them resolved', async () => {
    const result = await runFlows({
      ...base,
      reportDir: dir,
      spawnImpl,
      junitPath: 'out/r.xml',
      artifactsDir: 'shots',
    });
    const real = await realpath(dir);
    expect(result.junitPath).toBe(join(real, 'out/r.xml'));
    expect(result.artifactsDir).toBe(join(real, 'shots'));
  });
});

describe('the report directory itself', () => {
  it('refuses the filesystem root, the home directory and a missing directory', async () => {
    for (const reportDir of ['/', homedir(), join(root, 'nope')])
      await refused({ reportDir });
  });

  it('refuses a file as the report directory', async () => {
    await writeFile(join(root, 'f'), 'x');
    await refused({ reportDir: join(root, 'f') });
  });
});

describe('a stale or hard-linked report', () => {
  it('removes the old report, and a hard link only unlinks it', async () => {
    const victim = join(outside, 'victim.xml');
    await writeFile(victim, '');
    await link(victim, join(dir, 'junit.xml'));
    await runFlows({ ...base, reportDir: dir, spawnImpl });
    expect(existsSync(join(dir, 'junit.xml'))).toBe(false);
    expect(existsSync(victim)).toBe(true);
  });
});

describe('a pre-aborted run leaves the directory alone', () => {
  it('keeps an empty leftover report and does not spawn', async () => {
    await writeFile(join(dir, 'junit.xml'), '');
    const result = await runFlows({
      ...base,
      reportDir: dir,
      spawnImpl,
      signal: AbortSignal.abort(),
    });
    expect(result).toMatchObject({ outcome: 'cancelled', aborted: true });
    expect(existsSync(join(dir, 'junit.xml'))).toBe(true);
    expect(spawned).toBe(0);
  });
});

describe('an abort during the path checks does not spawn', () => {
  it('returns cancelled when the signal fires before launch', async () => {
    const controller = new AbortController();
    const pending = runFlows({
      ...base,
      reportDir: dir,
      spawnImpl,
      signal: controller.signal,
    });
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ outcome: 'cancelled', aborted: true });
    expect(spawned).toBe(0);
  });
});
