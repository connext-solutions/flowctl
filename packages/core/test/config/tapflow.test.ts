import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  effectiveConfig,
  parseConfig,
  resolveTapflow,
  RunError,
  type LoadedConfig,
} from '../../src/index.js';
import {
  addEnvOrigin,
  requireTrust,
  TrustStore,
} from '../../src/trust/index.js';
import { testOwnerKey, testStore } from '../trust-fixture.js';

const BASE = {
  defaultEnv: 'local',
  envs: {
    local: { baseUrl: 'http://127.0.0.1:4200' },
    staging: { baseUrl: 'http://127.0.0.1:4300' },
  },
  profiles: { admin: {} },
  tapflow: {
    relayUrl: 'ws://192.168.1.20:4000',
    tokenEnv: 'TAPFLOW_TOKEN',
    device: 'iPhone 15',
    build: { path: 'app/App.app', platform: 'ios' },
    flows: ['mobile/*.yaml'],
  },
};

const RELAY = 'http://192.168.1.20:4000';

function setup(grant: string[]): { s: TrustStore; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'flowctl-tf-'));
  mkdirSync(join(root, '.flows'));
  const s = testStore(parseConfig(BASE, root));
  for (const env of grant) addEnvOrigin(s, testOwnerKey(), env, 'call', RELAY);
  return { s: TrustStore.open(s.dir), root };
}

function effective(
  s: TrustStore,
  root: string,
  repo: Record<string, unknown> = BASE,
): { cfg: LoadedConfig; warnings: string[] } {
  const cfg = parseConfig(repo, root);
  return effectiveConfig(
    cfg,
    requireTrust(s, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
  );
}

const kind = (cfg: LoadedConfig, env: string): string | undefined => {
  try {
    resolveTapflow(cfg, env);
  } catch (e) {
    if (e instanceof RunError) return e.kind;
    throw e;
  }
  return undefined;
};

describe('tapflow config', () => {
  it('is absent by default and fills defaults when present', () => {
    expect(parseConfig({ ...BASE, tapflow: undefined }, '/r').tapflow).toBe(
      undefined,
    );
    const c = parseConfig(BASE, '/r');
    expect(c.tapflow?.allowedEnvs).toEqual(['local', 'staging']);
    expect(c.tapflow?.build?.platform).toBe('ios');
  });

  it('accepts overrides', () => {
    const c = parseConfig(
      { ...BASE, tapflow: { ...BASE.tapflow, allowedEnvs: ['local'] } },
      '/r',
    );
    expect(c.tapflow?.allowedEnvs).toEqual(['local']);
  });

  it.each([
    ['userinfo in the URL', { relayUrl: 'http://u:p@host:4000' }],
    ['a non-relay scheme', { relayUrl: 'ftp://host:4000' }],
    ['a token value as tokenEnv', { tokenEnv: 'sk-abc 123' }],
    ['an unknown key', { token: 'x' }],
    ['a bad platform', { build: { path: 'a', platform: 'tizen' } }],
  ])('rejects %s', (_n, patch) => {
    expect(() =>
      parseConfig({ ...BASE, tapflow: { ...BASE.tapflow, ...patch } }, '/r'),
    ).toThrow(ConfigError);
  });
});

describe('tapflow trust (ADR 0051)', () => {
  it('refuses an untrusted relay', () => {
    const { s, root } = setup([]);
    const { cfg } = effective(s, root);
    expect(kind(cfg, 'local')).toBe('env_not_trusted');
  });

  it('allows an env whose callOrigins list the relay, and returns its settings', () => {
    const { s, root } = setup(['local']);
    const { cfg } = effective(s, root);
    const r = resolveTapflow(cfg, 'local');
    expect(r).toMatchObject({
      env: 'local',
      relayOrigin: RELAY,
      tokenEnv: 'TAPFLOW_TOKEN',
      device: 'iPhone 15',
      flows: ['mobile/*.yaml'],
    });
    expect(r.build?.path).toBe(join(root, 'app/App.app'));
  });

  it('refuses an env the store did not grant, with a warning', () => {
    const { s, root } = setup(['local']);
    const { cfg, warnings } = effective(s, root);
    expect(kind(cfg, 'staging')).toBe('env_not_allowed');
    expect(warnings.join('\n')).toContain('staging');
  });

  it('only narrows: a repo allowedEnvs cannot widen past the store', () => {
    const { s, root } = setup(['local']);
    const { cfg } = effective(s, root, {
      ...BASE,
      tapflow: { ...BASE.tapflow, allowedEnvs: ['local', 'staging'] },
    });
    expect(cfg.tapflow?.allowedEnvs).toEqual(['local']);
    const narrowed = effective(s, root, {
      ...BASE,
      tapflow: { ...BASE.tapflow, allowedEnvs: [] },
    });
    expect(kind(narrowed.cfg, 'local')).toBe('env_not_trusted');
  });

  it('refuses an env missing from the repo allowedEnvs even when the store grants it', () => {
    const { s, root } = setup(['local', 'staging']);
    const { cfg } = effective(s, root, {
      ...BASE,
      tapflow: { ...BASE.tapflow, allowedEnvs: ['local'] },
    });
    expect(kind(cfg, 'staging')).toBe('env_not_allowed');
    expect(kind(cfg, 'local')).toBeUndefined();
  });

  it('treats ws and http as one relay origin, and another port as another relay', () => {
    const { s, root } = setup(['local']);
    const other = effective(s, root, {
      ...BASE,
      tapflow: { ...BASE.tapflow, relayUrl: 'http://192.168.1.20:4001' },
    });
    expect(kind(other.cfg, 'local')).toBe('env_not_trusted');
    const same = effective(s, root, {
      ...BASE,
      tapflow: { ...BASE.tapflow, relayUrl: 'http://192.168.1.20:4000/x' },
    });
    expect(kind(same.cfg, 'local')).toBeUndefined();
  });

  it('refuses a config that was not checked against the store', () => {
    expect(kind(parseConfig(BASE, '/r'), 'local')).toBe('env_not_trusted');
  });

  it('throws ConfigError when there is no tapflow block', () => {
    const cfg = parseConfig({ ...BASE, tapflow: undefined }, '/r');
    expect(() => resolveTapflow(cfg, 'local')).toThrow(ConfigError);
  });
});
