import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  effectiveConfig,
  matchFlows,
  parseConfig,
  resolveTapflow,
  tokenEnvState,
} from '../../src/index.js';
import { requireTrust } from '../../src/trust/index.js';
import { originKey } from '../../src/foundation/index.js';
import { addSystem1 } from '../../src/trust/index.js';
import { planTapflowRevoke, revokeTapflow } from '../../src/index.js';
import { TrustStore } from '../../src/trust/index.js';
import { editStore, testOwnerKey } from '../trust-fixture.js';
import { grant, plan, repo, setup, TF } from './tapflow-fixture.js';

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
      /too much matching work/,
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
    expect(matchFlows(root, ['f/a*.yaml'], { ops: 100 }).length).toBe(1);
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

describe('round 7 (R1, R2, R6, R7, R8)', () => {
  it('charges the budget by work, not by call', () => {
    const root = tmp();
    for (let i = 0; i < 20; i++) touch(root, `f/a${'a'.repeat(200)}${i}.yaml`);
    expect(() => matchFlows(root, ['f/a*a*a*a*b.yaml'], { ops: 5000 })).toThrow(
      /too much matching work/,
    );
  });

  it('refuses a revoke when a grant of the same env and relay appeared while confirming', () => {
    const { s } = setup();
    const g = grant(s, 'local');
    const rev = { env: 'local', relay: 'http://192.168.1.20:4000' };
    const plan1 = planTapflowRevoke(g, rev);
    grant(
      TrustStore.open(s.dir),
      'local',
      'http://192.168.1.20:4000',
      'TAPFLOW_OTHER',
    );
    expect(() =>
      revokeTapflow(TrustStore.open(s.dir), testOwnerKey(), rev, plan1),
    ).toThrow(/changed while you were confirming/);
    const fresh = planTapflowRevoke(TrustStore.open(s.dir), rev);
    revokeTapflow(TrustStore.open(s.dir), testOwnerKey(), rev, fresh);
    expect(TrustStore.open(s.dir).data.tapflow?.grants).toEqual([]);
  });

  it('says so when only hard-linked files match', () => {
    const root = tmp();
    touch(root, 'a.yaml');
    linkSync(join(root, 'a.yaml'), join(root, 'b.yaml'));
    expect(msg(() => matchFlows(root, ['*.yaml']))).toContain(
      'only matches hard-linked files, which are refused',
    );
  });

  it('turns an unreadable config directory into a bounded ConfigError', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    const cfg = parseConfig(repo(TF), root);
    const out = effectiveConfig(
      cfg,
      requireTrust(g, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
    );
    rmSync(root, { recursive: true });
    const m = msg(() => resolveTapflow(out.cfg, 'local'));
    expect(m).toBe('tapflow: the config directory cannot be read.');
  });

  it('guards the root when the block has no build file', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    const { build: _build, ...noBuild } = TF;
    const cfg = parseConfig(repo(noBuild), root);
    const out = effectiveConfig(
      cfg,
      requireTrust(g, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
    );
    rmSync(root, { recursive: true });
    expect(msg(() => resolveTapflow(out.cfg, 'local'))).toBe(
      'tapflow: the config directory cannot be read.',
    );
  });

  it('reads profiles through the signed accessor', () => {
    const { s } = setup();
    editStore(s.dir, (d) => ({
      ...d,
      profiles: { admin: { loginOrigins: [], envVars: [] } },
    }));
    expect(plan(TrustStore.open(s.dir), {}).message).toContain('not signed');
  });

  it('counts the token length in UTF-16 units, like the package', () => {
    const t = '😀'.repeat(8);
    expect(t.length).toBe(16);
    expect(tokenEnvState('T', { T: t }).kind).toBe('set');
    expect(tokenEnvState('T', { T: '😀'.repeat(7) }).kind).toBe('invalid');
    expect(tokenEnvState('T', { T: 'a'.repeat(512) }).kind).toBe('set');
    expect(tokenEnvState('T', { T: 'a'.repeat(513) }).kind).toBe('invalid');
    expect(tokenEnvState('T', { T: '😀'.repeat(300) }).kind).toBe('invalid');
  });
});
