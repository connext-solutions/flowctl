import { describe, expect, it } from 'vitest';
import {
  addEnvOrigin,
  addTapflow,
  planTapflow,
  requireTrust,
  TrustStore,
} from '../../src/trust/index.js';
import {
  effectiveConfig,
  parseConfig,
  tokenEnvState,
} from '../../src/index.js';
import { grant, LAN, plan, repo, setup, TF } from './tapflow-fixture.js';
import { testOwnerKey } from '../trust-fixture.js';

describe('system1 key and tapflow token (M1)', () => {
  it('refuses System 1 when its key variable is a Tapflow token, with no system1 section', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    const cfg = parseConfig(
      {
        ...repo(),
        system1: {
          baseUrl: 'https://s1.example.com',
          apiKeyEnv: 'tapflow_token',
        },
      },
      root,
    );
    const r = effectiveConfig(
      cfg,
      requireTrust(g, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
    );
    expect(r.cfg.trustView?.system1Refused).toContain('system1.apiKeyEnv');
    expect(r.cfg.trustView?.system1Refused).not.toContain('tapflow_token');
  });
});

describe('secret-looking token variables (L1)', () => {
  it.each([
    'GITHUB_TOKEN',
    'STRIPE_SECRET_KEY',
    'AWS_PROFILE',
    'DATABASE_URL',
    'DB_PASSWORD',
  ])('refuses %s and asks for a TAPFLOW_* variable', (tokenEnv) => {
    expect(plan(setup().s, { tokenEnv }).message).toContain('TAPFLOW_*');
  });

  it.each(['TAPFLOW_TOKEN', 'TAPFLOW_API_TOKEN', 'MY_RELAY_AUTH'])(
    'allows %s',
    (tokenEnv) => {
      const { s } = setup();
      expect(() =>
        planTapflow(s, { env: 'local', relay: LAN, tokenEnv }),
      ).not.toThrow();
    },
  );
});

describe('addTapflow needs the shown plan (L2)', () => {
  it('throws when no plan is given', () => {
    const { s } = setup();
    const add = { env: 'local', relay: LAN, tokenEnv: 'TAPFLOW_TOKEN' };
    expect(() =>
      addTapflow(s, testOwnerKey(), add, undefined as never),
    ).toThrow(/plan/);
  });
});

describe('a config read once (L4)', () => {
  it('uses the first answer of a getter for the check and the sealed block', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    const cfg = parseConfig(repo(TF), root);
    let reads = 0;
    const flipping = {
      ...cfg.tapflow,
      get relayUrl(): string {
        reads += 1;
        return reads === 1 ? TF.relayUrl : 'ws://203.0.113.9:4000';
      },
    };
    const input = { ...cfg, tapflow: flipping as never };
    const out = effectiveConfig(
      input,
      requireTrust(g, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
    );
    expect(out.cfg.tapflow?.relayUrl).toBe(TF.relayUrl);
    expect(reads).toBe(1);
  });
});

describe('relay and env origins (L8)', () => {
  it('refuses a relay that is an env visit origin, and an env origin that is a relay', () => {
    const { s } = setup();
    const key = testOwnerKey();
    addEnvOrigin(s, key, 'local', 'visit', 'http://192.168.1.77:9000');
    expect(
      plan(TrustStore.open(s.dir), { relay: 'http://192.168.1.77:9000' })
        .message,
    ).toContain('visit or call origin');
    const g = grant(TrustStore.open(s.dir), 'local');
    expect(() =>
      addEnvOrigin(g, key, 'local', 'call', 'http://192.168.1.20:4000'),
    ).toThrow(/Tapflow relay/);
  });
});

describe('tokenEnvState', () => {
  it('tells unset from invalid from set', () => {
    expect(tokenEnvState('T', {})).toEqual({ kind: 'unset' });
    expect(tokenEnvState('T', { T: '' })).toEqual({ kind: 'unset' });
    expect(tokenEnvState('T', { T: 'a\nb' })).toEqual({ kind: 'invalid' });
    expect(tokenEnvState('T', { T: 'abc' })).toEqual({
      kind: 'set',
      value: 'abc',
    });
  });
});
