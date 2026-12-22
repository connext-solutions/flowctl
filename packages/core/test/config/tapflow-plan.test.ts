import { describe, expect, it } from 'vitest';
import {
  addProductionOrigin,
  addProfileEnvVar,
  addSystem1,
  addTapflow,
  addTrustedEnv,
  planSystem1,
  planTapflow,
  trustedTapflow,
  TrustStore,
} from '../../src/trust/index.js';
import { editStore, testOwnerKey } from '../trust-fixture.js';
import { fail, grant, LAN, plan, setup } from './tapflow-fixture.js';

const key = testOwnerKey;

describe('planTapflow refusals (ADR 0051)', () => {
  it.each([
    ['a path', 'http://192.168.1.20:4000/x'],
    ['userinfo', 'http://u@192.168.1.20:4000'],
    ['a query', 'http://192.168.1.20:4000?a=1'],
    ['a hash', 'http://192.168.1.20:4000#a'],
    ['another scheme', 'ftp://192.168.1.20:4000'],
    ['an empty label', 'https://a..b'],
    ['a leading dot', 'https://.a'],
    ['a label starting with -', 'https://a.-b'],
    ['the unspecified IPv4', 'https://0.0.0.0'],
    ['the unspecified IPv6', 'https://[::]'],
    ['a link-local address', 'https://169.254.169.254'],
    ['a mapped link-local address', 'https://[::ffff:a9fe:a9fe]'],
    ['a dotted mapped link-local address', 'http://[::ffff:169.254.169.254]'],
  ])('refuses %s', (_n, relay) => {
    const { s } = setup();
    expect(plan(s, { relay })).toMatchObject({ kind: 'trust_entry_invalid' });
    expect(plan(s, { relay }).message).toContain('is not a relay');
  });

  it('refuses a token variable that is not an upper-case name', () => {
    const { s } = setup();
    for (const t of [
      'has space',
      '1X',
      '__proto__',
      'constructor',
      'toString',
      'tapflow_token',
      'GITHUB_TOKEN',
      'MY_RELAY_AUTH',
      'AWS_PROFILE',
      '*',
    ])
      expect(plan(s, { tokenEnv: t }).message, t).toContain(
        'not a Tapflow token variable',
      );
  });

  it('refuses a missing env and a production env', () => {
    const { s } = setup();
    expect(plan(s, { env: 'ghost' }).message).toContain(
      'is not in the trust store',
    );
    expect(
      plan(s, { env: 'prod', relay: 'https://relay.example.com' }).message,
    ).toContain('is classed production');
  });

  it('refuses a production origin host, and the host of a production env, at any port and case', () => {
    const { s } = setup();
    expect(
      plan(s, { relay: 'https://api.prod.example.com:9443' }).message,
    ).toContain('production host');
    expect(
      plan(s, { relay: 'https://ERP.example.com.:8443' }).message,
    ).toContain('production host');
  });

  it('compares a production IPv4 host with its IPv6-mapped forms', () => {
    const { s } = setup();
    addProductionOrigin(s, key(), 'https://10.0.0.5');
    const p = TrustStore.open(s.dir);
    for (const relay of [
      'https://[::ffff:a00:5]',
      'https://[::ffff:10.0.0.5]:8443',
      'wss://10.0.0.5',
    ])
      expect(plan(p, { relay }).message, relay).toContain('production host');
  });

  it('treats a mapped private address as private and a mapped public one as public', () => {
    const { s } = setup();
    expect(() =>
      planTapflow(s, {
        env: 'local',
        relay: 'ws://[::ffff:c0a8:114]:4000',
        tokenEnv: 'TAPFLOW_T',
      }),
    ).not.toThrow();
    expect(plan(s, { relay: 'ws://[::ffff:808:808]:4000' }).message).toContain(
      'plain http or ws',
    );
    expect(
      plan(s, { relay: 'http://relay.example.com:4000' }).message,
    ).toContain('plain http or ws');
    expect(() =>
      planTapflow(s, {
        env: 'local',
        relay: 'wss://relay.example.com',
        tokenEnv: 'TAPFLOW_T',
      }),
    ).not.toThrow();
    expect(() =>
      planTapflow(s, {
        env: 'local',
        relay: 'ws://[::1]:4000',
        tokenEnv: 'TAPFLOW_T',
      }),
    ).not.toThrow();
  });

  it('refuses a ci store and a repeated grant, and keeps every earlier grant', () => {
    const { s } = setup();
    const g = grant(s, 'local');
    expect(plan(g, {}).message).toContain('nothing was changed');
    const more = grant(
      grant(g, 'staging'),
      'staging',
      'https://relay.example.com',
      'TAPFLOW_OTHER',
    );
    expect(trustedTapflow(more)?.grants).toEqual([
      { envName: 'local', origin: LAN, tokenEnv: 'TAPFLOW_TOKEN' },
      { envName: 'staging', origin: LAN, tokenEnv: 'TAPFLOW_TOKEN' },
      {
        envName: 'staging',
        origin: 'https://relay.example.com',
        tokenEnv: 'TAPFLOW_OTHER',
      },
    ]);
    editStore(g.dir, (d) => ({ ...d, markers: ['ci'] }));
    expect(plan(TrustStore.open(g.dir), { env: 'staging' }).message).toContain(
      'marked ci',
    );
  });

  it('refuses a section that is not owner-signed', () => {
    const { s } = setup();
    const g = grant(s, 'local');
    editStore(g.dir, (d) =>
      d.tapflow === undefined
        ? d
        : {
            ...d,
            tapflow: {
              ...d.tapflow,
              grants: [
                { envName: 'local', origin: 'http://evil:1', tokenEnv: 'X' },
              ],
            },
          },
    );
    expect(fail(() => trustedTapflow(TrustStore.open(g.dir))).kind).toBe(
      'trust_tampered',
    );
  });

  it('writes nothing when the store changed after the plan was shown', () => {
    const { s } = setup();
    const add = { env: 'local', relay: LAN, tokenEnv: 'TAPFLOW_TOKEN' };
    const shown = planTapflow(s, add).after;
    grant(s, 'staging');
    const r = fail(() => addTapflow(s, key(), add, shown));
    expect(r.message).toContain('changed while you were confirming');
    expect(trustedTapflow(TrustStore.open(s.dir))?.grants).toHaveLength(1);
    expect(() =>
      addTapflow(s, key(), add, planTapflow(TrustStore.open(s.dir), add).after),
    ).not.toThrow();
  });
});

describe('one variable, one purpose (ADR 0051)', () => {
  it('refuses a System 1 key variable, without case, in both directions', () => {
    const { s } = setup();
    addSystem1(s, key(), {
      host: 'api.typesafe.ai:443',
      apiKeyEnv: 'Tapflow_Key',
      envs: ['local'],
    });
    const withS1 = TrustStore.open(s.dir);
    expect(plan(withS1, { tokenEnv: 'TAPFLOW_KEY' }).message).toContain(
      'System 1 key variable',
    );
    const g = grant(withS1, 'local');
    const r = fail(() =>
      planSystem1(g, {
        host: 'b.example:443',
        apiKeyEnv: 'tapflow_token',
        envs: ['local'],
      }),
    );
    expect(r.message).toContain('already a Tapflow token variable');
  });

  it('refuses a profile variable, without case, in both directions', () => {
    const { s } = setup();
    addProfileEnvVar(s, key(), 'admin', {
      name: 'tapflow_pw',
      kind: 'secret',
    });
    const p = TrustStore.open(s.dir);
    expect(plan(p, { tokenEnv: 'TAPFLOW_PW' }).message).toContain(
      'profile "admin"',
    );
    const g = grant(p, 'local');
    expect(() =>
      addProfileEnvVar(g, key(), 'admin', {
        name: 'Tapflow_Token',
        kind: 'secret',
      }),
    ).toThrow('Tapflow token variable');
  });
});

describe('relay and env origins (ADR 0051)', () => {
  it('refuses a relay on the origin of any trusted env', () => {
    const { s } = setup();
    expect(plan(s, { relay: 'http://127.0.0.1:4200' }).message).toContain(
      'origin of the env "local"',
    );
    expect(plan(s, { relay: 'http://127.0.0.1:4300' }).message).toContain(
      'origin of the env "staging"',
    );
  });

  it('refuses a new env on the origin of a granted relay', () => {
    const { s } = setup();
    const g = grant(s, 'local');
    expect(() =>
      addTrustedEnv(g, key(), 'lan', { origin: LAN, class: 'local' }),
    ).toThrow('is a Tapflow relay');
  });
});

describe('canonical origin comparison (ADR 0051)', () => {
  it.each([
    ['http://relay.lan.:4000', 'ws://relay.lan:4000'],
    ['http://[::ffff:a00:5]:4000', 'ws://10.0.0.5:4000'],
    ['http://[::ffff:a00:5]:4000', 'ws://[::ffff:10.0.0.5]:4000'],
    ['http://10.0.0.5:4000', 'ws://[::ffff:a00:5]:4000'],
  ])(
    'refuses a relay equal to an env origin written as %s (env first)',
    (envOrigin, relay) => {
      const { s } = setup();
      addTrustedEnv(s, key(), 'lan', { origin: envOrigin, class: 'local' });
      expect(plan(TrustStore.open(s.dir), { relay }).message).toContain(
        'is the origin of the env "lan"',
      );
    },
  );

  it.each([
    ['wss://relay.example.com', 'https://relay.example.com.'],
    ['ws://10.0.0.5:4000', 'http://[::ffff:a00:5]:4000'],
    ['ws://10.0.0.5:4000', 'http://[::ffff:10.0.0.5]:4000'],
    ['wss://relay.lan:4000', 'https://relay.lan.:4000'],
  ])(
    'refuses an env whose origin is the relay %s written as %s (relay first)',
    (relay, envOrigin) => {
      const { s } = setup();
      const g = grant(s, 'local', relay);
      expect(() =>
        addTrustedEnv(g, key(), 'lan', { origin: envOrigin, class: 'local' }),
      ).toThrow('is a Tapflow relay');
    },
  );
});

describe('test and ci stores', () => {
  it('allows only a loopback relay in a test store', () => {
    const { s } = setup();
    editStore(s.dir, (d) => ({ ...d, markers: ['test'] }));
    const t = TrustStore.open(s.dir);
    expect(plan(t, { relay: 'https://relay.example.com' }).message).toContain(
      'A test store allows only a relay on this machine',
    );
    expect(plan(t, { relay: LAN }).message).toContain(
      'A test store allows only a relay on this machine',
    );
    expect(() =>
      planTapflow(t, {
        env: 'local',
        relay: 'ws://127.0.0.1:4000',
        tokenEnv: 'TAPFLOW_T',
      }),
    ).not.toThrow();
  });
});
