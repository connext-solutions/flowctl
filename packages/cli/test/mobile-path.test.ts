import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inside, realish } from '../src/mobile-bin.js';
import {
  mobileProject,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-path-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

function repoWithTapflow() {
  const p = mobileProject(relay.url);
  mkdirSync(join(p.root, 'bin'));
  writeFileSync(join(p.root, 'bin', 'tapflow'), '#!/bin/sh\n', { mode: 0o755 });
  chmodSync(join(p.root, 'bin', 'tapflow'), 0o755);
  return p;
}
const go = (p: ReturnType<typeof mobileProject>, path: string) =>
  run(p, ['mobile', 'run', '--build', '9'], {
    env: { PATH: path },
    tmpdir: tmp,
  });

describe('inside, with the file system and platform injected', () => {
  const map = new Map([['/x/link', '/Repo/bin']]);
  const real = (p: string): string => {
    const r = map.get(p);
    if (r === undefined) throw new Error('ENOENT');
    return r;
  };
  it('compares case-folded only where the platform folds', () => {
    expect(inside('/Repo', '/repo/bin', { real, fold: true })).toBe(true);
    expect(inside('/Repo', '/repo/bin', { real, fold: false })).toBe(false);
  });
  it('follows a link in front of a folder that does not exist yet', () => {
    expect(inside('/Repo', '/x/link/new/tapflow', { real, fold: false })).toBe(
      true,
    );
    expect(realish('/x/link/new', real)).toBe('/Repo/bin/new');
  });
  it('does not treat a sibling with the same prefix as inside', () => {
    expect(inside('/Repo', '/Repo-other/bin', { real, fold: true })).toBe(
      false,
    );
  });
});

describe('a tapflow inside the repository through another spelling', () => {
  it('is refused when the absolute PATH entry is a symlink into the repository', async () => {
    const p = repoWithTapflow();
    const link = join(tmp, 'link');
    symlinkSync(join(p.root, 'bin'), link);
    const r = await go(p, link);
    expect(r.code).toBe(2);
    expect(r.err).toContain('found inside this repository');
  });

  it('is refused when the PATH entry names the repository in other letter case', async (ctx) => {
    const p = repoWithTapflow();
    const swapped = join(
      realpathSync(p.root).replace(/flowctl-mobile-/, 'FLOWCTL-MOBILE-'),
      'bin',
    );
    if (!existsSync(swapped)) return ctx.skip();
    const r = await go(p, swapped);
    expect(r.code).toBe(2);
    expect(r.err).toContain('found inside this repository');
  });
});
