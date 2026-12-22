import { linkSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, matchFlows } from '../../src/index.js';
import { originKey } from '../../src/foundation/index.js';
import { addSystem1 } from '../../src/trust/index.js';
import { planTapflowRevoke, revokeTapflow } from '../../src/index.js';
import { TrustStore } from '../../src/trust/index.js';
import { editStore, testOwnerKey } from '../trust-fixture.js';
import { grant, plan, setup } from './tapflow-fixture.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'flowctl-r6-'));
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

describe('matchFlows budgets and messages (A1-A3)', () => {
  it('stops at the comparison budget, and 64 identical globs cost one', () => {
    const root = tmp();
    for (let i = 0; i < 50; i++) touch(root, `f/a${i}.txt`);
    expect(() => matchFlows(root, ['f/a*.yaml'], { ops: 10 })).toThrow(
      /too many comparisons/,
    );
    const many = tmp();
    for (let i = 0; i < 3000; i++) touch(many, `f/${'a'.repeat(60)}${i}.yaml`);
    const globs = Array.from({ length: 64 }, () => 'f/a*a*a*.yaml');
    const t = Date.now();
    expect(matchFlows(many, globs, { matches: 5000 }).length).toBe(3000);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('skips a name that cannot match before it counts a comparison', () => {
    const root = tmp();
    for (let i = 0; i < 50; i++) touch(root, `f/b${i}.yaml`);
    touch(root, 'f/a1.yaml');
    expect(matchFlows(root, ['f/a*.yaml'], { ops: 1 }).length).toBe(1);
  });

  it('escapes hidden characters of the glob in its messages', () => {
    const root = tmp();
    touch(root, 'a.yaml');
    expect(msg(() => matchFlows(root, ['x\u200b*.yaml']))).toBe(
      'tapflow.flows: "x\\u{200B}*.yaml" matches no file.',
    );
  });

  it('says so when every match starts with -', () => {
    const root = tmp();
    touch(root, '-d/x.yaml');
    expect(msg(() => matchFlows(root, ['*/x.yaml']))).toContain(
      'starts with -',
    );
  });

  it('skips a file with more than one hard link, both names', () => {
    const root = tmp();
    touch(root, 'a.yaml');
    linkSync(join(root, 'a.yaml'), join(root, 'b.yaml'));
    touch(root, 'c.yaml');
    expect(matchFlows(root, ['*.yaml']).map((p) => p.slice(-6))).toEqual([
      'c.yaml',
    ]);
  });
});

describe('loopback aliases (B4)', () => {
  it.each([
    'http://app.localhost:4200',
    'http://localhost.localdomain:4200',
    'ws://a.b.localhost:4200',
  ])('%s is the loopback key', (o) => {
    expect(originKey(o)).toBe(originKey('http://127.0.0.1:4200'));
  });

  it('keeps another host and another port apart', () => {
    expect(originKey('http://notlocalhost:4200')).not.toBe(
      originKey('http://127.0.0.1:4200'),
    );
    expect(originKey('http://app.localhost:4201')).not.toBe(
      originKey('http://127.0.0.1:4200'),
    );
  });
});

describe('relay against System 1 host and profile login origins (B6)', () => {
  it('refuses a System 1 host', () => {
    const { s } = setup();
    addSystem1(s, testOwnerKey(), {
      host: 'relay.example.com:443',
      apiKeyEnv: 'S1_KEY',
      envs: ['local'],
    });
    expect(
      plan(TrustStore.open(s.dir), { relay: 'https://relay.example.com' })
        .message,
    ).toContain('System 1 host');
  });

  it('refuses a profile login origin', () => {
    const { s } = setup();
    const value = { loginOrigins: ['http://192.168.1.50:9000'], envVars: [] };
    editStore(s.dir, (d) => ({
      ...d,
      profiles: {
        admin: {
          ...value,
          sig: testOwnerKey().signEntry({
            id: 'admin',
            kind: 'profiles',
            value,
          }),
        },
      },
    }));
    expect(
      plan(TrustStore.open(s.dir), { relay: 'ws://192.168.1.50:9000' }).message,
    ).toContain('profile login origin');
  });
});

describe('trust revoke tapflow (B5)', () => {
  it('removes the grants of an env at a relay and keeps the others', () => {
    const { s } = setup();
    const g = grant(grant(s, 'local'), 'staging');
    const rev = { env: 'local', relay: 'http://192.168.1.20:4000' };
    const { after } = planTapflowRevoke(g, rev);
    expect(after.grants.map((x) => x.envName)).toEqual(['staging']);
    revokeTapflow(g, testOwnerKey(), rev, after);
    expect(
      TrustStore.open(s.dir).data.tapflow?.grants.map((x) => x.envName),
    ).toEqual(['staging']);
  });

  it('refuses an unknown grant, a bad relay and a missing plan', () => {
    const { s } = setup();
    const g = grant(s, 'local');
    const rev = { env: 'local', relay: 'http://192.168.1.20:4000' };
    expect(() => planTapflowRevoke(g, { ...rev, env: 'staging' })).toThrow(
      /no Tapflow grant/,
    );
    expect(() => planTapflowRevoke(g, { ...rev, relay: 'nope' })).toThrow(
      /not a relay/,
    );
    expect(() =>
      revokeTapflow(g, testOwnerKey(), rev, undefined as never),
    ).toThrow(/plan/);
    expect(ConfigError).toBeDefined();
  });
});
