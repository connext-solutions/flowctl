import { describe, expect, it } from 'vitest';
import { parseRelay } from '../../src/foundation/index.js';
import {
  addEnvOrigin,
  addTrustedEnv,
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
import { editStore, testOwnerKey } from '../trust-fixture.js';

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

describe('only TAPFLOW_* token variables (B2)', () => {
  it.each([
    'GITHUB_TOKEN',
    'STRIPE_SECRET_KEY',
    'AWS_PROFILE',
    'DATABASE_URL',
    'MY_RELAY_AUTH',
    'TAPFLOW',
    'TAPFLOW_',
  ])('refuses %s and asks for a TAPFLOW_* variable', (tokenEnv) => {
    expect(plan(setup().s, { tokenEnv }).message).toContain('TAPFLOW_');
  });

  it.each(['TAPFLOW_TOKEN', 'TAPFLOW_API_TOKEN', 'TAPFLOW_X'])(
    'allows %s',
    (tokenEnv) => {
      const { s } = setup();
      expect(() =>
        planTapflow(s, { env: 'local', relay: LAN, tokenEnv }),
      ).not.toThrow();
    },
  );

  it('refuses at use time a grant whose variable is not TAPFLOW_*', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    const cfg = parseConfig(repo(TF), root);
    editStore(g.dir, (d) => {
      const value = {
        grants: [
          {
            envName: 'local',
            origin: 'http://192.168.1.20:4000',
            tokenEnv: 'GITHUB_TOKEN',
          },
        ],
      };
      return {
        ...d,
        tapflow: {
          ...value,
          sig: testOwnerKey().signEntry({
            id: 'tapflow',
            kind: 'tapflow',
            value,
          }),
        },
      };
    });
    const out = effectiveConfig(
      {
        ...cfg,
        tapflow: { ...cfg.tapflow, tokenEnv: 'GITHUB_TOKEN' } as never,
      },
      requireTrust(TrustStore.open(g.dir), {
        projectDir: cfg.root,
        flowsDir: cfg.flowsPath,
      }),
    );
    expect(out.cfg.trustView?.tapflowRefused).toContain('re-grant');
  });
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

describe('loopback aliases are one origin (B1)', () => {
  it.each([
    'http://localhost:4200',
    'http://localhost.:4200',
    'ws://[::1]:4200',
    'http://127.0.0.2:4200',
    'ws://127.0.0.1:4200',
  ])('refuses relay %s against an env on 127.0.0.1:4200', (relay) => {
    const { s } = setup();
    expect(plan(s, { relay }).message).toMatch(
      /origin of the env|a relay is a separate/,
    );
  });

  it('allows another port, and refuses the reverse direction', () => {
    const { s } = setup();
    expect(() =>
      planTapflow(s, {
        env: 'local',
        relay: 'http://localhost:4201',
        tokenEnv: 'TAPFLOW_TOKEN',
      }),
    ).not.toThrow();
    const g = grant(s, 'local', 'http://localhost:4999');
    expect(() =>
      addTrustedEnv(g, testOwnerKey(), 'other', {
        origin: 'http://127.0.0.1:4999',
        class: 'local',
      }),
    ).toThrow(/Tapflow relay/);
    expect(() =>
      addEnvOrigin(g, testOwnerKey(), 'local', 'call', 'http://[::1]:4999'),
    ).toThrow(/Tapflow relay/);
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
    const long = 'abcdefghijklmnop';
    const reason = (v: string): string | undefined => {
      const s = tokenEnvState('T', { T: v });
      return s.kind === 'invalid' ? s.reason : undefined;
    };
    expect(reason('abc')).toBe('too short');
    expect(reason('a'.repeat(513))).toBe('too long');
    expect(reason(`${long} x`)).toBe('contains whitespace');
    expect(reason(`${long}\u00a0`)).toBe('contains whitespace');
    expect(reason(`${long}\u0301`)).toBe('contains a combining mark');
    expect(reason(`${long}\u0001`)).toBe('contains a control character');
    expect(reason(`${long}\u200b`)).toBe('contains a format character');
    expect(tokenEnvState('T', { T: long })).toEqual({
      kind: 'set',
      value: long,
    });
  });
});

describe('NFC and later relay ranges', () => {
  it('normalises a build path and a flow instead of refusing them', () => {
    const c = parseConfig(
      {
        ...repo({
          ...TF,
          build: { path: 'e\u0301.apk', platform: 'ios' },
          flows: ['e\u0301/*.yaml'],
        }),
      },
      '/r',
    );
    expect(c.tapflow?.build?.path).toBe('\u00e9.apk');
    expect(c.tapflow?.flows).toEqual(['\u00e9/*.yaml']);
  });

  it.each([
    'https://[fec0::1]',
    'https://[100::1]',
    'https://[2001::1]',
    'https://[2001:0:4136::1]',
    'https://[2001:db8::1]',
    'https://ho\ufe0fst.example.com',
  ])('refuses relay %s (L7)', (relay) => {
    expect(parseRelay(relay)).toBeUndefined();
  });
});
