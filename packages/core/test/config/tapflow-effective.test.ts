import { describe, expect, it } from 'vitest';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { addProfileEnvVar, TrustStore } from '../../src/trust/index.js';
import {
  effectiveConfig,
  parseConfig,
  resolveTapflow,
} from '../../src/index.js';
import { requireTrust } from '../../src/trust/index.js';
import { editStore, testOwnerKey } from '../trust-fixture.js';
import {
  ENVS,
  effective,
  grant,
  LAN,
  refusal,
  repo,
  setup,
  TF,
} from './tapflow-fixture.js';

const GRANT_HINT = 'flowctl trust add tapflow <env> <relay> <TOKEN_ENV>';
const R2 = 'https://relay.example.com';

/** Replaces the store's `tapflow` grants with `grants`, signed by the owner (what a hand-signed store could hold). */
function setGrants(
  dir: string,
  grants: { envName: string; origin: string; tokenEnv: string }[],
): void {
  editStore(dir, (d) => {
    const value = { grants };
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
}

describe('effective tapflow: grants are tuples (ADR 0051)', () => {
  it('is off without a store section', () => {
    const { s, root } = setup();
    expect(refusal(effective(s, root).cfg, 'local')).toEqual({
      kind: 'env_not_trusted',
      message: `The trust store has no tapflow section, so Tapflow is off. Allow a relay with: ${GRANT_HINT}`,
    });
  });

  it('returns the checked settings, with a canonical relay and a real build path', () => {
    const { s, root } = setup();
    const { cfg, warnings } = effective(grant(s, 'local'), root, {
      ...TF,
      allowedEnvs: ['local'],
      relayUrl: 'WS://192.168.1.20:4000/',
    });
    expect(warnings).toEqual([]);
    expect(resolveTapflow(cfg, 'local')).toEqual({
      env: 'local',
      relayUrl: 'ws://192.168.1.20:4000',
      relayOrigin: LAN,
      tokenEnv: 'TAPFLOW_TOKEN',
      device: 'iPhone 15',
      build: {
        path: join(realpathSync(root), 'app/App.app.zip'),
        platform: 'ios',
      },
      flows: ['mobile/*.yaml'],
      root,
    });
  });

  it('serves several envs from one relay, each on its own grant', () => {
    const { s, root } = setup();
    const g = grant(grant(s, 'local'), 'shared');
    const { cfg, warnings } = effective(g, root, {
      ...TF,
      allowedEnvs: ['local', 'shared', 'staging'],
    });
    expect(warnings).toEqual([
      'tapflow.allowedEnvs lists staging, which is not a trusted local or shared env with a Tapflow grant for this relay and token variable; Tapflow stays off there.',
    ]);
    expect(cfg.tapflow?.allowedEnvs).toEqual(['local', 'shared']);
    expect(refusal(cfg, 'staging')).toEqual({
      kind: 'env_not_allowed',
      message:
        'Tapflow is not allowed in env "staging"; allowed: local, shared.',
    });
  });

  it('refuses a relay or a token variable that is not paired with the grant', () => {
    const { s, root } = setup();
    const g = grant(grant(s, 'local'), 'staging', R2, 'OTHER_TOKEN');
    const notPaired = (relayUrl: string, tokenEnv: string): string =>
      refusal(effective(g, root, { ...TF, relayUrl, tokenEnv }).cfg, 'local')
        .message;
    const msg = (relay: string): string =>
      `tapflow.tokenEnv X is not a token variable the trust store allows with the relay ${relay}. Restore it, or allow it with: ${GRANT_HINT}`;
    expect(notPaired('ws://192.168.1.20:4000', 'OTHER_TOKEN')).toBe(
      msg(LAN).replace('X', 'OTHER_TOKEN'),
    );
    expect(notPaired(R2, 'TAPFLOW_TOKEN')).toBe(
      msg(R2).replace('X', 'TAPFLOW_TOKEN'),
    );
    expect(notPaired('http://192.168.1.20:4001', 'TAPFLOW_TOKEN')).toBe(
      `tapflow.relayUrl http://192.168.1.20:4001 is not a relay the trust store allows (${LAN}, ${R2}). Restore it, or allow it with: ${GRANT_HINT}`,
    );
    expect(
      notPaired('ws://192.168.1.20:4000', 'AWS_SECRET_ACCESS_KEY'),
    ).toContain('AWS_SECRET_ACCESS_KEY');
  });

  it('drops an env whose grant is for another relay, even though both are granted', () => {
    const { s, root } = setup();
    const g = grant(grant(s, 'local'), 'staging', R2, 'OTHER_TOKEN');
    const { cfg } = effective(g, root, {
      ...TF,
      allowedEnvs: ['local', 'staging'],
    });
    expect(cfg.tapflow?.allowedEnvs).toEqual(['local']);
  });

  it('drops a production env even if a signed section lists it, and an env that is not in the config', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    setGrants(g.dir, [
      { envName: 'local', origin: LAN, tokenEnv: 'TAPFLOW_TOKEN' },
      { envName: 'prod', origin: LAN, tokenEnv: 'TAPFLOW_TOKEN' },
      { envName: 'ghost', origin: LAN, tokenEnv: 'TAPFLOW_TOKEN' },
    ]);
    const { cfg, warnings } = effective(TrustStore.open(g.dir), root, {
      ...TF,
      allowedEnvs: ['local', 'prod', 'ghost'],
    });
    expect(warnings).toEqual([
      'tapflow.allowedEnvs lists prod, ghost, which is not a trusted local or shared env with a Tapflow grant for this relay and token variable; Tapflow stays off there.',
    ]);
    expect(cfg.tapflow?.allowedEnvs).toEqual(['local']);
  });

  it('drops an env the store refused, such as one pointing at another origin', () => {
    const { s, root } = setup();
    const g = grant(grant(s, 'local'), 'staging');
    const cfg = parseConfig(
      {
        ...repo({ ...TF, allowedEnvs: ['local', 'staging'] }),
        envs: { ...ENVS, local: { baseUrl: 'http://127.0.0.1:4999' } },
      },
      root,
    );
    const out = effectiveConfig(
      cfg,
      requireTrust(g, { projectDir: cfg.root, flowsDir: cfg.flowsPath }),
    );
    expect(out.cfg.tapflow?.allowedEnvs).toEqual(['staging']);
    expect(out.warnings).toContain(
      'tapflow.allowedEnvs lists local, which is not a trusted local or shared env with a Tapflow grant for this relay and token variable; Tapflow stays off there.',
    );
  });

  it('refuses a relay on a production host or on any env origin, even when a signed section lists it', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    const via = (origin: string, relayUrl: string): string => {
      setGrants(g.dir, [
        { envName: 'local', origin, tokenEnv: 'TAPFLOW_TOKEN' },
      ]);
      return refusal(
        effective(TrustStore.open(g.dir), root, { ...TF, relayUrl }).cfg,
        'local',
      ).message;
    };
    expect(
      via('https://erp.example.com:8443', 'wss://erp.example.com:8443'),
    ).toBe(
      "tapflow.relayUrl: https://erp.example.com:8443 is on a production host (a production origin, or a production env's origin); Tapflow never reaches it.",
    );
    expect(via('http://127.0.0.1:4300', 'ws://127.0.0.1:4300')).toBe(
      'tapflow.relayUrl: http://127.0.0.1:4300 is the origin of the env "staging"; a relay is a separate service.',
    );
  });

  it('refuses a token variable that System 1 or a profile also uses, when the store already holds both', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    editStore(g.dir, (d) => {
      const value = {
        allowedHosts: ['api.typesafe.ai:443'],
        apiKeyEnvs: ['tapflow_token'],
        allowedEnvs: ['local'],
      };
      return {
        ...d,
        system1: {
          ...value,
          sig: testOwnerKey().signEntry({
            id: 'system1',
            kind: 'system1',
            value,
          }),
        },
      };
    });
    expect(
      refusal(effective(TrustStore.open(g.dir), root).cfg, 'local').message,
    ).toBe(
      'tapflow.tokenEnv: "TAPFLOW_TOKEN" is a System 1 key variable in this store; use another variable for the Tapflow token.',
    );
    const { s: s2, root: r2 } = setup();
    const g2 = grant(s2, 'local');
    editStore(g2.dir, (d) => {
      const value = {
        loginOrigins: [],
        envVars: [{ name: 'tapflow_token', kind: 'secret' as const }],
      };
      return {
        ...d,
        profiles: {
          ...d.profiles,
          admin: {
            ...value,
            sig: testOwnerKey().signEntry({
              id: 'admin',
              kind: 'profiles',
              value,
            }),
          },
        },
      };
    });
    expect(
      refusal(effective(TrustStore.open(g2.dir), r2).cfg, 'local').message,
    ).toContain('profile "admin"');
    expect(() =>
      addProfileEnvVar(g2, testOwnerKey(), 'admin', {
        name: 'TAPFLOW_TOKEN',
        kind: 'secret',
      }),
    ).toThrow();
  });

  it('explains an empty or fully refused allowedEnvs', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    expect(
      refusal(effective(g, root, { ...TF, allowedEnvs: [] }).cfg, 'local')
        .message,
    ).toBe(
      'tapflow.allowedEnvs is empty, so Tapflow is off. List the envs it may run in.',
    );
    expect(
      refusal(
        effective(g, root, { ...TF, allowedEnvs: ['staging'] }).cfg,
        'local',
      ).message,
    ).toBe(
      `No env of tapflow.allowedEnvs (staging) may run Tapflow with this relay and token variable. Allow a local or shared env with: ${GRANT_HINT}`,
    );
  });

  it.each([
    ['wss://relay.example.com:443', R2],
    ['https://RELAY.Example.com.', R2],
    ['ws://[::1]:4000', 'http://[::1]:4000'],
    ['ws://[::ffff:7f00:1]:4000', 'http://127.0.0.1:4000'],
    ['ws://localhost:80', 'http://localhost'],
    ['HTTP://192.168.1.20:4000/', LAN],
  ])('matches %s against the grant as %s', (relayUrl, origin) => {
    const { s, root } = setup();
    const g = grant(s, 'local', origin);
    const { cfg } = effective(g, root, {
      ...TF,
      relayUrl,
      allowedEnvs: ['local'],
    });
    expect(resolveTapflow(cfg, 'local').relayOrigin).toBe(origin);
  });

  it('treats another port or scheme security as another relay', () => {
    const { s, root } = setup();
    const g = grant(s, 'local', R2);
    for (const relayUrl of [
      'ws://relay.example.com',
      'wss://relay.example.com:8443',
    ]) {
      const { cfg } = effective(g, root, { ...TF, relayUrl });
      expect(refusal(cfg, 'local').kind, relayUrl).toBe('env_not_trusted');
    }
  });
});
