import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addProductionOrigin,
  addTapflow,
  addTrustedEnv,
  planTapflow,
  requireTrust,
  TrustStore,
} from '../../src/trust/index.js';
import {
  effectiveConfig,
  parseConfig,
  resolveTapflow,
  RunError,
  type LoadedConfig,
} from '../../src/index.js';
import { testOwnerKey, testStore } from '../trust-fixture.js';

export const ENVS = {
  local: { baseUrl: 'http://127.0.0.1:4200' },
  staging: { baseUrl: 'http://127.0.0.1:4300' },
  shared: { baseUrl: 'https://shared.example.com' },
  prod: { baseUrl: 'https://erp.example.com' },
};
export const LAN = 'http://192.168.1.20:4000';
export const TF = {
  relayUrl: 'ws://192.168.1.20:4000',
  tokenEnv: 'TAPFLOW_TOKEN',
  device: 'iPhone 15',
  build: { path: 'app/App.app.zip', platform: 'ios' },
  flows: ['mobile/*.yaml'],
};
export const repo = (tapflow: Record<string, unknown> = TF) => ({
  defaultEnv: 'local',
  envs: ENVS,
  profiles: { admin: {} },
  tapflow,
});

export function setup(): { s: TrustStore; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'flowctl-tf-'));
  mkdirSync(join(root, '.flows'));
  const base = parseConfig(
    { ...repo(), envs: { local: ENVS.local, staging: ENVS.staging } },
    root,
  );
  const s = testStore(base);
  const key = testOwnerKey();
  addTrustedEnv(s, key, 'shared', {
    origin: 'https://shared.example.com',
    class: 'shared',
  });
  addTrustedEnv(s, key, 'prod', {
    origin: 'https://erp.example.com',
    class: 'production',
  });
  addProductionOrigin(
    TrustStore.open(s.dir),
    key,
    'https://api.prod.example.com',
  );
  return { s: TrustStore.open(s.dir), root };
}

export const grant = (
  s: TrustStore,
  env: string,
  relay = LAN,
  tokenEnv = 'TAPFLOW_TOKEN',
): TrustStore => {
  const add = { env, relay, tokenEnv };
  addTapflow(s, testOwnerKey(), add, planTapflow(s, add).after);
  return TrustStore.open(s.dir);
};

export function effective(
  s: TrustStore,
  root: string,
  tapflow?: Record<string, unknown>,
) {
  const cfg = parseConfig(repo(tapflow), root);
  return effectiveConfig(
    cfg,
    requireTrust(s, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
  );
}

export const fail = (fn: () => unknown): { kind: string; message: string } => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RunError) return { kind: e.kind, message: e.hint };
    if (e instanceof Error && 'kind' in e)
      return { kind: String(e.kind), message: e.message };
    throw e;
  }
  throw new Error('did not throw');
};
export const refusal = (cfg: LoadedConfig, env: string) =>
  fail(() => resolveTapflow(cfg, env));
export const plan = (
  s: TrustStore,
  add: { env?: string; relay?: string; tokenEnv?: string },
) =>
  fail(() =>
    planTapflow(s, {
      env: 'local',
      relay: LAN,
      tokenEnv: 'TAPFLOW_TOKEN',
      ...add,
    }),
  );
