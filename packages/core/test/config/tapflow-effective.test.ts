import { describe, expect, it } from 'vitest';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TrustStore } from '../../src/trust/index.js';
import {
  ConfigError,
  parseConfig,
  resolveTapflow,
  type LoadedConfig,
} from '../../src/index.js';
import { editStore, testOwnerKey } from '../trust-fixture.js';
import {
  effective,
  grant,
  LAN,
  refusal,
  repo,
  setup,
  TF,
} from './tapflow-fixture.js';

describe('effective tapflow (ADR 0051)', () => {
  it('is off without a store section', () => {
    const { s, root } = setup();
    const { cfg } = effective(s, root);
    expect(refusal(cfg, 'local')).toEqual({
      kind: 'env_not_trusted',
      message:
        'The trust store has no tapflow section, so Tapflow is off. Allow a relay with: flowctl trust add tapflow <env> <relay> <TOKEN_ENV>',
    });
  });

  it('returns the checked settings, with a canonical relay and a contained build path', () => {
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
      build: { path: join(root, 'app/App.app'), platform: 'ios' },
      flows: ['mobile/*.yaml'],
      root,
    });
  });

  it('drops envs the section does not allow, trusted or not, with one exact warning', () => {
    const { s, root } = setup();
    const { cfg, warnings } = effective(grant(s, 'local'), root, {
      ...TF,
      allowedEnvs: ['local', 'staging', 'ghost'],
    });
    expect(warnings).toEqual([
      'tapflow.allowedEnvs lists staging, ghost, which is not a trusted local or shared env that the trust store allows for Tapflow; Tapflow stays off there.',
    ]);
    expect(refusal(cfg, 'staging')).toEqual({
      kind: 'env_not_allowed',
      message: 'Tapflow is not allowed in env "staging"; allowed: local.',
    });
    expect(() => resolveTapflow(cfg, 'local')).not.toThrow();
  });

  it('allows a shared env, and drops a production env even if a signed section lists it', () => {
    const { s, root } = setup();
    const g = grant(grant(s, 'local'), 'shared');
    expect(
      resolveTapflow(
        effective(g, root, { ...TF, allowedEnvs: ['shared'] }).cfg,
        'shared',
      ).env,
    ).toBe('shared');
    editStore(g.dir, (d) => {
      if (d.tapflow === undefined) return d;
      const { sig: _sig, ...value } = d.tapflow;
      const next = { ...value, allowedEnvs: [...value.allowedEnvs, 'prod'] };
      return {
        ...d,
        tapflow: {
          ...next,
          sig: testOwnerKey().signEntry({
            id: 'tapflow',
            kind: 'tapflow',
            value: next,
          }),
        },
      };
    });
    const { cfg, warnings } = effective(TrustStore.open(g.dir), root, {
      ...TF,
      allowedEnvs: ['local', 'prod'],
    });
    expect(warnings).toEqual([
      'tapflow.allowedEnvs lists prod, which is not a trusted local or shared env that the trust store allows for Tapflow; Tapflow stays off there.',
    ]);
    expect(refusal(cfg, 'prod').kind).toBe('env_not_allowed');
  });

  it('refuses a relay outside the section and a token variable outside it', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    expect(
      refusal(
        effective(g, root, { ...TF, relayUrl: 'http://192.168.1.20:4001' }).cfg,
        'local',
      ),
    ).toEqual({
      kind: 'env_not_trusted',
      message: `tapflow.relayUrl http://192.168.1.20:4001 is not a relay the trust store allows (${LAN}). Restore it, or allow it with: flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`,
    });
    expect(
      refusal(
        effective(g, root, { ...TF, tokenEnv: 'AWS_SECRET_ACCESS_KEY' }).cfg,
        'local',
      ),
    ).toEqual({
      kind: 'env_not_trusted',
      message:
        'tapflow.tokenEnv AWS_SECRET_ACCESS_KEY is not a token variable the trust store allows (TAPFLOW_TOKEN). Restore it, or allow it with: flowctl trust add tapflow <env> <relay> <TOKEN_ENV>',
    });
  });

  it('refuses a relay on a production host even when a signed section lists it', () => {
    const { s, root } = setup();
    const g = grant(s, 'local');
    editStore(g.dir, (d) => {
      if (d.tapflow === undefined) return d;
      const { sig: _sig, ...value } = d.tapflow;
      const next = {
        ...value,
        allowedOrigins: ['https://erp.example.com:8443'],
      };
      return {
        ...d,
        tapflow: {
          ...next,
          sig: testOwnerKey().signEntry({
            id: 'tapflow',
            kind: 'tapflow',
            value: next,
          }),
        },
      };
    });
    const { cfg } = effective(TrustStore.open(g.dir), root, {
      ...TF,
      relayUrl: 'wss://erp.example.com:8443',
    });
    expect(refusal(cfg, 'local').message).toBe(
      'tapflow.relayUrl https://erp.example.com:8443 is on a production host; Tapflow never reaches it.',
    );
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
      'No env of tapflow.allowedEnvs (staging) may run Tapflow. Allow a local or shared env with: flowctl trust add tapflow <env> <relay> <TOKEN_ENV>',
    );
  });

  it.each([
    ['wss://relay.example.com:443', 'https://relay.example.com'],
    ['https://RELAY.Example.com.', 'https://relay.example.com'],
    ['ws://[::1]:4000', 'http://[::1]:4000'],
    ['ws://localhost:80', 'http://localhost'],
    ['HTTP://192.168.1.20:4000/', LAN],
  ])('matches %s against the section as %s', (relayUrl, origin) => {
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
    const g = grant(s, 'local', 'https://relay.example.com');
    for (const relayUrl of [
      'ws://relay.example.com',
      'wss://relay.example.com:8443',
    ]) {
      const { cfg } = effective(g, root, { ...TF, relayUrl });
      expect(refusal(cfg, 'local').kind, relayUrl).toBe('env_not_trusted');
    }
  });

  it('refuses a tapflow block that effectiveConfig did not narrow', () => {
    const { s, root } = setup();
    const { cfg } = effective(grant(s, 'local'), root);
    const swapped = {
      ...cfg,
      tapflow: {
        ...TF,
        allowedEnvs: ['local'],
        relayUrl: 'http://evil.example:1',
      },
    } as unknown as LoadedConfig;
    expect(refusal(swapped, 'local').kind).toBe('env_not_trusted');
    expect(refusal(parseConfig(repo(), root), 'local').kind).toBe(
      'env_not_trusted',
    );
    expect(() =>
      resolveTapflow(
        parseConfig({ ...repo(), tapflow: undefined }, root),
        'local',
      ),
    ).toThrow(ConfigError);
  });

  it('refuses a build path that a symlink leads out of the config directory', () => {
    const { s, root } = setup();
    const outside = mkdtempSync(join(tmpdir(), 'flowctl-out-'));
    writeFileSync(join(outside, 'App.app'), 'x');
    symlinkSync(outside, join(root, 'link'));
    symlinkSync(join(outside, 'App.app'), join(root, 'file-link'));
    const g = grant(s, 'local');
    for (const path of ['link/App.app', 'file-link', 'link/new/App.app']) {
      const { cfg } = effective(g, root, {
        ...TF,
        allowedEnvs: ['local'],
        build: { path, platform: 'ios' },
      });
      expect(() => resolveTapflow(cfg, 'local'), path).toThrow(ConfigError);
    }
  });
});
