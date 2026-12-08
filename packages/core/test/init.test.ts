import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ConfigError,
  findFlows,
  initProject,
  loadConfig,
  parseConfig,
} from '../src/index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flowctl-init-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (rel: string): string => readFileSync(join(dir, rel), 'utf8');
const tree = (): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();

describe('initProject', () => {
  it('writes a config the loader accepts, with safe defaults', () => {
    const r = initProject({ dir });
    const cfg = loadConfig(undefined, dir);
    expect(cfg.flowsDir).toBe('.flows');
    expect(cfg.defaultEnv).toBe('local');
    expect(cfg.envs['local']?.baseUrl).toBe('http://localhost:3000');
    expect(Object.keys(cfg.profiles)).toEqual(['user']);
    expect(cfg.system1).toBeUndefined();
    expect(r.created).toEqual([
      'flowctl.config.yaml',
      '.flows/example.yaml',
      '.gitignore',
    ]);
  });

  it('takes the base URL from the caller and records its origin only', () => {
    initProject({ dir, baseUrl: 'https://localhost:4200/app?x=1' });
    expect(loadConfig(undefined, dir).envs['local']?.baseUrl).toBe(
      'https://localhost:4200',
    );
  });

  it('writes an example flow that loads and carries no comment', () => {
    initProject({ dir });
    const cfg = loadConfig(undefined, dir);
    const flows = findFlows(cfg.flowsPath, Object.keys(cfg.profiles), {});
    expect(flows.map((f) => f.name)).toEqual(['example']);
    expect(read('.flows/example.yaml')).not.toContain('#');
    expect(read('flowctl.config.yaml')).not.toContain('#');
  });

  it('appends the evidence and session paths to .gitignore once', () => {
    writeFileSync(join(dir, '.gitignore'), 'node_modules');
    initProject({ dir });
    expect(read('.gitignore')).toBe(
      'node_modules\n.flows/.runs/\n.flows/.auth/\n',
    );
    rmSync(join(dir, 'flowctl.config.yaml'));
    rmSync(join(dir, '.flows', 'example.yaml'));
    const again = initProject({ dir });
    expect(read('.gitignore')).toBe(
      'node_modules\n.flows/.runs/\n.flows/.auth/\n',
    );
    expect(again.created).not.toContain('.gitignore');
  });

  it('adds only the missing .gitignore line and accepts a leading slash', () => {
    writeFileSync(join(dir, '.gitignore'), '/.flows/.auth/\n');
    initProject({ dir });
    expect(read('.gitignore')).toBe('/.flows/.auth/\n.flows/.runs/\n');
  });

  it('refuses an existing config and writes nothing', () => {
    writeFileSync(join(dir, 'flowctl.config.yaml'), 'defaultEnv: x\n');
    const before = tree();
    expect(() => initProject({ dir })).toThrow(ConfigError);
    expect(() => initProject({ dir })).toThrow(/already exists/);
    expect(tree()).toEqual(before);
    expect(read('flowctl.config.yaml')).toBe('defaultEnv: x\n');
  });

  it('refuses an existing example flow and writes nothing else', () => {
    mkdirSync(join(dir, '.flows'));
    writeFileSync(join(dir, '.flows', 'example.yaml'), 'mine\n');
    expect(() => initProject({ dir })).toThrow(/already exists/);
    expect(tree()).toEqual(['.flows', '.flows/example.yaml']);
    expect(read('.flows/example.yaml')).toBe('mine\n');
  });

  it('refuses a config that is a dangling symlink', () => {
    symlinkSync(join(dir, 'nowhere'), join(dir, 'flowctl.config.yaml'));
    expect(() => initProject({ dir })).toThrow(/already exists/);
    expect(existsSync(join(dir, '.flows'))).toBe(false);
  });

  it('refuses a .flows that is a symlink', () => {
    const other = mkdtempSync(join(tmpdir(), 'flowctl-init-other-'));
    try {
      symlinkSync(other, join(dir, '.flows'));
      expect(() => initProject({ dir })).toThrow(ConfigError);
      expect(readdirSync(other)).toEqual([]);
      expect(existsSync(join(dir, 'flowctl.config.yaml'))).toBe(false);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it.each([
    ['not a URL', 'not a url'],
    ['credentials', 'https://user:pass@localhost:3000'],
    ['a non-web scheme', 'file:///etc/passwd'],
  ])('refuses a base URL with %s before writing', (_, baseUrl) => {
    expect(() => initProject({ dir, baseUrl })).toThrow(ConfigError);
    expect(tree()).toEqual([]);
  });

  it('refuses a .gitignore that is a symlink before writing anything', () => {
    symlinkSync(join(dir, 'nowhere'), join(dir, '.gitignore'));
    expect(() => initProject({ dir })).toThrow(ConfigError);
    expect(tree()).toEqual(['.gitignore']);
  });

  it('refuses a directory that does not exist', () => {
    expect(() => initProject({ dir: join(dir, 'missing') })).toThrow(
      /does not exist/,
    );
  });

  it('writes no trust store, credentials or session files', () => {
    initProject({ dir });
    expect(tree()).toEqual([
      '.flows',
      '.flows/example.yaml',
      '.gitignore',
      'flowctl.config.yaml',
    ]);
    const cfg = parseConfig(parse(read('flowctl.config.yaml')), dir);
    expect(JSON.stringify(cfg)).not.toMatch(/password|secret|token|apiKey/i);
  });
});
