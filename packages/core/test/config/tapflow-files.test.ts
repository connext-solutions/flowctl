import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  closeSync,
  symlinkSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, matchFlows, openContained } from '../../src/index.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'flowctl-files-'));

describe('openContained', () => {
  const setup = () => {
    const root = tmp();
    const outside = tmp();
    return { root, outside };
  };

  it('opens a plain file and returns its size', () => {
    const { root } = setup();
    writeFileSync(join(root, 'a.apk'), 'abc');
    const f = openContained(join(root, 'a.apk'), { root, maxBytes: 10 });
    expect(f.size).toBe(3);
    closeSync(f.fd);
  });

  it('refuses a hard link to a file outside', () => {
    const { root, outside } = setup();
    writeFileSync(join(outside, 'x'), 'abc');
    linkSync(join(outside, 'x'), join(root, 'a.apk'));
    expect(() =>
      openContained(join(root, 'a.apk'), { root, maxBytes: 10 }),
    ).toThrow(ConfigError);
  });

  it('refuses a symlink, also one swapped in after the check', () => {
    const { root, outside } = setup();
    writeFileSync(join(outside, 'x'), 'abc');
    writeFileSync(join(root, 'a.apk'), 'abc');
    renameSync(join(root, 'a.apk'), join(root, 'b.apk'));
    symlinkSync(join(outside, 'x'), join(root, 'a.apk'));
    expect(() =>
      openContained(join(root, 'a.apk'), { root, maxBytes: 10 }),
    ).toThrow(ConfigError);
  });

  it('refuses a file over the size cap', () => {
    const { root } = setup();
    writeFileSync(join(root, 'a.apk'), 'abcdef');
    expect(() =>
      openContained(join(root, 'a.apk'), { root, maxBytes: 3 }),
    ).toThrow(ConfigError);
  });

  it('refuses a FIFO without hanging', () => {
    const { root } = setup();
    spawnSync('mkfifo', [join(root, 'a.apk')]);
    expect(() =>
      openContained(join(root, 'a.apk'), { root, maxBytes: 10 }),
    ).toThrow(ConfigError);
  });
});

describe('matchFlows', () => {
  const tree = (): string => {
    const root = tmp();
    mkdirSync(join(root, 'flows/sub'), { recursive: true });
    mkdirSync(join(root, '.tapflow/flows'), { recursive: true });
    for (const f of [
      'flows/a.yaml',
      'flows/sub/b.yml',
      'flows/.secret.yaml',
      'flows/c.txt',
      '.tapflow/flows/d.yaml',
    ])
      writeFileSync(join(root, f), 'x');
    return root;
  };

  it('matches wildcards, ** and the tool folder, never a dot-leading name', () => {
    const root = tree();
    const names = (g: string[]): string[] =>
      matchFlows(root, g).map((p) => p.slice(p.indexOf('flows')));
    expect(names(['flows/*.yaml'])).toEqual(['flows/a.yaml']);
    expect(names(['flows/**/*.yaml', 'flows/**/*.yml'])).toEqual([
      'flows/a.yaml',
      'flows/sub/b.yml',
    ]);
    expect(names(['.tapflow/flows/*.yaml'])).toEqual(['flows/d.yaml']);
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
    expect(matchFlows(root, ['flows/link/*.yaml'])).toEqual([]);
  });

  it('stops at too many matches or directories', () => {
    const root = tmp();
    mkdirSync(join(root, 'f'));
    for (let i = 0; i < 501; i++) writeFileSync(join(root, `f/${i}.yaml`), 'x');
    expect(() => matchFlows(root, ['f/*.yaml'])).toThrow(ConfigError);
    const deep = tmp();
    for (let i = 0; i < 20; i++) mkdirSync(join(deep, `d${i}`));
    expect(matchFlows(deep, ['**/*.yaml'])).toEqual([]);
  });
});
