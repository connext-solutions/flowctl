import { describe, expect, it } from 'vitest';
import {
  addSystem1,
  planSystem1,
  trustedTapflow,
  TrustStore,
  planTapflow,
} from '../../src/trust/index.js';
import { editStore, testOwnerKey } from '../trust-fixture.js';
import { fail, grant, LAN, plan, setup } from './tapflow-fixture.js';

describe('planTapflow refusals (ADR 0051)', () => {
  it.each([
    ['a path', 'http://192.168.1.20:4000/x'],
    ['userinfo', 'http://u@192.168.1.20:4000'],
    ['a query', 'http://192.168.1.20:4000?a=1'],
    ['a hash', 'http://192.168.1.20:4000#a'],
    ['another scheme', 'ftp://192.168.1.20:4000'],
  ])('refuses %s', (_n, relay) => {
    const { s } = setup();
    expect(plan(s, { relay })).toMatchObject({ kind: 'trust_entry_invalid' });
    expect(plan(s, { relay }).message).toContain('is not a relay');
  });

  it('refuses a bad token variable name and the prototype keys', () => {
    const { s } = setup();
    for (const tokenEnv of ['has space', '1X', '__proto__', 'constructor', '*'])
      expect(plan(s, { tokenEnv }).message, tokenEnv).toContain(
        'exact environment variable name',
      );
  });

  it('refuses a System 1 key variable, and System 1 refuses a Tapflow token variable', () => {
    const { s } = setup();
    addSystem1(s, testOwnerKey(), {
      host: 'api.typesafe.ai:443',
      apiKeyEnv: 'TYPESAFE_API_KEY',
      envs: ['local'],
    });
    const withS1 = TrustStore.open(s.dir);
    expect(plan(withS1, { tokenEnv: 'TYPESAFE_API_KEY' }).message).toContain(
      'System 1 key variable',
    );
    const withTf = grant(withS1, 'local');
    const r = fail(() =>
      planSystem1(withTf, {
        host: 'b.example:443',
        apiKeyEnv: 'TAPFLOW_TOKEN',
        envs: ['local'],
      }),
    );
    expect(r.message).toContain('already a Tapflow token variable');
  });

  it('refuses a missing env and a production env', () => {
    const { s } = setup();
    expect(plan(s, { env: 'ghost' }).message).toContain(
      'is not in the trust store',
    );
    expect(
      plan(s, { env: 'prod', relay: 'https://relay.example.com' }).message,
    ).toContain('is production');
  });

  it('refuses a production origin host and the host of a production env, at any port', () => {
    const { s } = setup();
    expect(
      plan(s, { relay: 'https://api.prod.example.com:9443' }).message,
    ).toContain('production host');
    expect(
      plan(s, { relay: 'https://ERP.example.com.:8443' }).message,
    ).toContain('production host');
  });

  it('allows plain http and ws only on a private network', () => {
    const { s } = setup();
    expect(
      plan(s, { relay: 'http://relay.example.com:4000' }).message,
    ).toContain('plain http or ws');
    expect(plan(s, { relay: 'ws://8.8.8.8:4000' }).message).toContain(
      'plain http or ws',
    );
    expect(() =>
      planTapflow(s, {
        env: 'local',
        relay: 'wss://relay.example.com',
        tokenEnv: 'T',
      }),
    ).not.toThrow();
    expect(() =>
      planTapflow(s, { env: 'local', relay: 'ws://[::1]:4000', tokenEnv: 'T' }),
    ).not.toThrow();
  });

  it("refuses the env's own origin, a ci store and a repeat", () => {
    const { s } = setup();
    expect(plan(s, { relay: 'http://127.0.0.1:4200' }).message).toContain(
      'origin of the env',
    );
    const g = grant(s, 'local');
    expect(plan(g, {}).message).toContain('nothing was changed');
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
            tapflow: { ...d.tapflow, allowedOrigins: ['http://evil:1'] },
          },
    );
    expect(fail(() => trustedTapflow(TrustStore.open(g.dir))).kind).toBe(
      'trust_tampered',
    );
  });

  it('keeps earlier grants when adding another', () => {
    const { s } = setup();
    const g = grant(
      grant(s, 'local'),
      'staging',
      'https://relay.example.com',
      'OTHER_TOKEN',
    );
    expect(trustedTapflow(g)).toEqual({
      allowedOrigins: [LAN, 'https://relay.example.com'],
      tokenEnvs: ['TAPFLOW_TOKEN', 'OTHER_TOKEN'],
      allowedEnvs: ['local', 'staging'],
    });
  });
});
