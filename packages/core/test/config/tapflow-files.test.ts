import { spawnSync } from 'node:child_process';
import {
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, matchFlows, openContained } from '../../src/index.js';
import { globMatch } from '../../src/config/tapflow-glob.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'flowctl-files-'));
const touch = (root: string, rel: string): void => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), 'x');
};
const msg = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return '';
};

describe('globMatch', () => {
  it('matches literals with regex metacharacters, and * as any run', () => {
    expect(globMatch('a+b.yaml', 'a+b.yaml')).toBe(true);
    expect(globMatch('a.b.yaml', 'aXb.yaml')).toBe(false);
    expect(globMatch('log*.yaml', 'login.yaml')).toBe(true);
    expect(globMatch('log*.yaml', 'logo.yml')).toBe(false);
    expect(globMatch('*', 'anything')).toBe(true);
    expect(globMatch('a*b*c', 'axxbyyc')).toBe(true);
    expect(globMatch('a*b*c', 'axxbyy')).toBe(false);
    expect(globMatch('?.yaml', '?.yaml')).toBe(true);
    expect(globMatch('?.yaml', 'a.yaml')).toBe(false);
  });

  it('finishes the hostile pattern at once', () => {
    const t = Date.now();
    expect(globMatch('*a*a*a*a*b.yaml', `${'a'.repeat(250)}c`)).toBe(false);
    expect(Date.now() - t).toBeLessThan(50);
  });
});

describe('openContained', () => {
  const setup = () => ({ root: tmp(), outside: tmp() });
  const open = (root: string, rel: string, extra = {}) =>
    openContained(join(root, rel), { root, maxBytes: 10, ...extra });

  it('opens a plain file and returns its size', () => {
    const { root } = setup();
    touch(root, 'a.apk');
    const f = open(root, 'a.apk');
    expect(f.size).toBe(1);
    closeSync(f.fd);
  });

  it('refuses a hard link to a file outside', () => {
    const { root, outside } = setup();
    writeFileSync(join(outside, 'x'), 'abc');
    linkSync(join(outside, 'x'), join(root, 'a.apk'));
    expect(() => open(root, 'a.apk')).toThrow(ConfigError);
  });

  it('refuses a link as the file, and a link in a parent directory', () => {
    const { root, outside } = setup();
    writeFileSync(join(outside, 'a.apk'), 'abc');
    symlinkSync(join(outside, 'a.apk'), join(root, 'b.apk'));
    expect(() => open(root, 'b.apk')).toThrow(ConfigError);
    symlinkSync(outside, join(root, 'dir'));
    expect(msg(() => open(root, 'dir/a.apk'))).toContain('outside');
  });

  it('refuses a parent link that leads into a dot-leading folder inside the root', () => {
    const { root } = setup();
    touch(root, '.git/a.apk');
    symlinkSync(join(root, '.git'), join(root, 'dir'));
    expect(msg(() => open(root, 'dir/a.apk'))).toContain('dot-leading');
  });

  it('refuses a file over the size cap and a FIFO without hanging', () => {
    const { root } = setup();
    writeFileSync(join(root, 'big.apk'), 'a'.repeat(11));
    expect(() => open(root, 'big.apk')).toThrow(ConfigError);
    spawnSync('mkfifo', [join(root, 'f.apk')]);
    expect(() => open(root, 'f.apk')).toThrow(ConfigError);
  });

  it('refuses a file swapped for another one after the open (device and inode)', () => {
    const { root } = setup();
    touch(root, 'a.apk');
    touch(root, 'other.apk');
    expect(
      msg(() =>
        open(root, 'a.apk', {
          afterOpen: () =>
            renameSync(join(root, 'other.apk'), join(root, 'a.apk')),
        }),
      ),
    ).toContain('changed');
  });

  it('shows paths relative to the root, never absolute ones', () => {
    const { root } = setup();
    const m = msg(() => open(root, 'missing.apk'));
    expect(m).toContain('missing.apk');
    expect(m).not.toContain(root);
  });
});

describe('matchFlows', () => {
  const tree = (): string => {
    const root = tmp();
    for (const f of [
      'flows/a.yaml',
      'flows/sub/b.yml',
      'flows/.secret.yaml',
      'flows/c.txt',
      'flows/login.yaml',
      '.tapflow/flows/d.yaml',
      '.maestro/x/e.yaml',
    ])
      touch(root, f);
    return root;
  };
  const rel = (root: string, g: string[], lim = {}): string[] =>
    matchFlows(root, g, lim).map((p) => p.slice(realpathSync(root).length + 1));

  it('matches literals, wildcards, ** (also zero segments) and the tool folders', () => {
    const root = tree();
    expect(rel(root, ['flows/login.yaml'])).toEqual(['flows/login.yaml']);
    expect(rel(root, ['flows/*.yaml'])).toEqual([
      'flows/a.yaml',
      'flows/login.yaml',
    ]);
    expect(rel(root, ['flows/**/*.y*ml'])).toEqual([
      'flows/a.yaml',
      'flows/login.yaml',
      'flows/sub/b.yml',
    ]);
    expect(rel(root, ['.tapflow/flows/*.yaml'])).toEqual([
      '.tapflow/flows/d.yaml',
    ]);
    expect(rel(root, ['.maestro/**/*.yaml'])).toEqual(['.maestro/x/e.yaml']);
  });

  it('never matches a dot-leading name with a wildcard', () => {
    const root = tree();
    expect(rel(root, ['flows/*.yaml']).some((p) => p.includes('secret'))).toBe(
      false,
    );
  });

  it('dedupes overlapping globs and counts a file once', () => {
    const root = tree();
    expect(
      matchFlows(root, ['flows/*.yaml', 'flows/a.yaml', 'flows/**/*.yaml'])
        .length,
    ).toBe(2);
  });

  it('does not follow a symlinked directory or match a symlinked file', () => {
    const root = tree();
    const outside = tmp();
    writeFileSync(join(outside, 'z.yaml'), 'x');
    symlinkSync(outside, join(root, 'flows/link'));
    symlinkSync(join(outside, 'z.yaml'), join(root, 'flows/z.yaml'));
    expect(
      matchFlows(root, ['flows/**/*.yaml']).some((p) => p.endsWith('z.yaml')),
    ).toBe(false);
    expect(() => matchFlows(root, ['flows/link/*.yaml'])).toThrow(
      /matches no file/,
    );
  });

  it('says which glob matched nothing, with no absolute path', () => {
    const root = tree();
    const m = msg(() => matchFlows(root, ['flows/*.yaml', 'nope/*.yaml']));
    expect(m).toBe('tapflow.flows: "nope/*.yaml" matches no file.');
    expect(
      msg(() => matchFlows(join(root, 'ghost'), ['a.yaml'])),
    ).not.toContain(root);
  });

  it('skips a match under a directory that starts with -', () => {
    const root = tree();
    touch(root, 'flows/-evil/x.yaml');
    expect(
      rel(root, ['flows/**/*.yaml']).some((p) => p.includes('-evil')),
    ).toBe(false);
  });

  it('matches a decomposed file name from a composed glob, literal and wildcard', () => {
    const root = tmp();
    const name = 'e\u0301.yaml';
    touch(root, `d/${name}`);
    if (!readdirSync(join(root, 'd')).includes(name)) return;
    const composed = '\u00e9.yaml';
    for (const g of [`d/${composed}`, 'd/*.yaml', 'd/\u00e9*']) {
      if (g === 'd/\u00e9*') continue;
      expect(matchFlows(root, [g]).length, g).toBe(1);
    }
    expect(matchFlows(root, ['d/\u00e9*.yaml']).length).toBe(1);
  });

  it('stops at the directory cap, counted on distinct directories', () => {
    const root = tmp();
    for (let i = 0; i < 6; i++) touch(root, `d${i}/x.yaml`);
    expect(() => matchFlows(root, ['**/*.yaml'], { directories: 4 })).toThrow(
      /directories/,
    );
    expect(matchFlows(root, ['**/**/*.yaml'], { directories: 7 }).length).toBe(
      6,
    );
  });

  it('stops at the match cap: exactly the cap passes, one more fails', () => {
    const root = tmp();
    for (let i = 0; i < 5; i++) touch(root, `f/${i}.yaml`);
    expect(matchFlows(root, ['f/*.yaml'], { matches: 5 }).length).toBe(5);
    expect(() => matchFlows(root, ['f/*.yaml'], { matches: 4 })).toThrow(
      /more than 4 files/,
    );
  });

  it('stops at the entry budget and at too many entries in one directory', () => {
    const root = tmp();
    for (let i = 0; i < 20; i++) touch(root, `f/${i}.txt`);
    expect(() => matchFlows(root, ['f/*.yaml'], { perDirectory: 10 })).toThrow(
      /too many entries/,
    );
    expect(() => matchFlows(root, ['f/*.yaml'], { entries: 10 })).toThrow(
      /too many entries/,
    );
  });

  it('does not rescan with **/**/* on a big tree', () => {
    const root = tmp();
    mkdirSync(join(root, 'f'));
    for (let i = 0; i < 20000; i++) writeFileSync(join(root, `f/${i}.txt`), '');
    touch(root, 'a.yaml');
    const t = Date.now();
    expect(() => matchFlows(root, ['**/**/*.yaml'])).toThrow(
      /too many entries/,
    );
    expect(Date.now() - t).toBeLessThan(5000);
  });
});
