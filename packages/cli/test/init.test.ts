import {
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '@flowctl/core';
import { runCli } from '../src/main.js';

let dir: string;
let out: string[];
let err: string[];
const openStore = vi.fn(() => {
  throw new Error('init must not open the trust store');
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flowctl-cli-init-'));
  out = [];
  err = [];
  openStore.mockClear();
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
    out.push(String(s));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
    err.push(String(s));
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const run = (...argv: string[]): Promise<number> =>
  runCli(['init', ...argv], { openStore });

describe('flowctl init', () => {
  it('scaffolds the project in --dir without a config or a trust store', async () => {
    expect(await run('--dir', dir, '--base-url', 'http://localhost:4200')).toBe(
      0,
    );
    expect(openStore).not.toHaveBeenCalled();
    expect(loadConfig(undefined, dir).envs['local']?.baseUrl).toBe(
      'http://localhost:4200',
    );
    expect(out.join('')).toContain('created flowctl.config.yaml');
    expect(out.join('')).toContain('flowctl trust init');
    expect(readdirSync(dir).sort()).toEqual([
      '.flows',
      '.gitignore',
      'flowctl.config.yaml',
    ]);
  });

  it('defaults --dir to the current directory', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
    expect(await run()).toBe(0);
    cwd.mockRestore();
    expect(readdirSync(dir)).toContain('flowctl.config.yaml');
  });

  it('exits 2 with a hint and leaves an existing config alone', async () => {
    writeFileSync(join(dir, 'flowctl.config.yaml'), 'mine: true\n');
    expect(await run('--dir', dir)).toBe(2);
    expect(err.join('')).toContain('already exists');
    expect(err.join('')).toContain('Remove it');
    expect(readFileSync(join(dir, 'flowctl.config.yaml'), 'utf8')).toBe(
      'mine: true\n',
    );
    expect(readdirSync(dir)).toEqual(['flowctl.config.yaml']);
  });

  it('exits 2 for a base URL with credentials and writes nothing', async () => {
    expect(await run('--dir', dir, '--base-url', 'http://a:b@localhost')).toBe(
      2,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it('exits 2 for a positional argument', async () => {
    expect(await run('extra', '--dir', dir)).toBe(2);
    expect(readdirSync(dir)).toEqual([]);
  });
});
