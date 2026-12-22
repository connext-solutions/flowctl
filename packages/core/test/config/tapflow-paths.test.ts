import { describe, expect, it } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigError,
  parseConfig,
  resolveTapflow,
  type LoadedConfig,
} from '../../src/index.js';
import { effective, grant, refusal, setup, TF } from './tapflow-fixture.js';

function granted(
  path: string,
  root: string,
  s: ReturnType<typeof setup>['s'],
): LoadedConfig {
  return effective(s, root, {
    ...TF,
    allowedEnvs: ['local'],
    build: { path, platform: 'ios' },
  }).cfg;
}

describe('tapflow build path containment (ADR 0051)', () => {
  const outside = mkdtempSync(join(tmpdir(), 'flowctl-out-'));
  writeFileSync(join(outside, 'App.app.zip'), 'x');

  it('refuses links that lead out, dangling links and a link as the file', () => {
    const { s: s0, root } = setup();
    const s = grant(s0, 'local');
    symlinkSync(outside, join(root, 'link'));
    symlinkSync(join(outside, 'App.app.zip'), join(root, 'file.app.zip'));
    symlinkSync(join(root, 'nowhere'), join(root, 'dangling'));
    symlinkSync(join(root, 'nowhere.app.zip'), join(root, 'dangling.app.zip'));
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'inner'));
    for (const path of [
      'link/App.app.zip',
      'file.app.zip',
      'link/new/x.app.zip',
      'dangling/x.app.zip',
      'dangling.app.zip',
    ])
      expect(
        () => resolveTapflow(granted(path, root, s), 'local'),
        path,
      ).toThrow(ConfigError);
    writeFileSync(join(root, 'real/ok.apk'), 'x');
    expect(
      resolveTapflow(granted('inner/ok.apk', root, s), 'local').build?.path,
    ).toBe(join(realpathSync(root), 'real/ok.apk'));
  });

  it('refuses a directory as the build, and accepts a file that does not exist yet', () => {
    const { s: s0, root } = setup();
    const s = grant(s0, 'local');
    mkdirSync(join(root, 'dir.app.zip'));
    expect(() =>
      resolveTapflow(granted('dir.app.zip', root, s), 'local'),
    ).toThrow('is not a regular file');
    expect(
      resolveTapflow(granted('build/new.tgz', root, s), 'local').build?.path,
    ).toBe(join(realpathSync(root), 'build/new.tgz'));
  });
});

describe('tapflow narrowed block is frozen (ADR 0051)', () => {
  it('cannot be changed after narrowing, so resolveTapflow keeps the checked values', () => {
    const { s, root } = setup();
    const { cfg } = effective(grant(s, 'local'), root, {
      ...TF,
      allowedEnvs: ['local'],
    });
    const tf = cfg.tapflow;
    if (tf === undefined) throw new Error('no tapflow');
    expect(() => {
      tf.relayUrl = 'ws://evil.example:1';
    }).toThrow(TypeError);
    expect(() => {
      tf.tokenEnv = 'AWS_SECRET_ACCESS_KEY';
    }).toThrow(TypeError);
    expect(() => tf.allowedEnvs.push('staging')).toThrow(TypeError);
    expect(() => tf.flows?.push('x')).toThrow(TypeError);
    const r = resolveTapflow(cfg, 'local');
    expect(r.relayUrl).toBe('ws://192.168.1.20:4000');
    expect(r.tokenEnv).toBe('TAPFLOW_TOKEN');
    r.flows.push('changed');
    expect(resolveTapflow(cfg, 'local').flows).toEqual(['mobile/*.yaml']);
  });

  it('refuses a block that effectiveConfig did not narrow, however it is built', () => {
    const { s, root } = setup();
    const { cfg } = effective(grant(s, 'local'), root);
    const swapped: LoadedConfig = {
      ...cfg,
      tapflow: parseConfig(
        {
          defaultEnv: 'local',
          envs: { local: { baseUrl: 'http://127.0.0.1:4200' } },
          profiles: { admin: {} },
          tapflow: { ...TF, relayUrl: 'http://evil.example:1' },
        },
        root,
      ).tapflow,
    };
    expect(refusal(swapped, 'local').kind).toBe('env_not_trusted');
    expect(
      refusal(
        {
          ...cfg,
          tapflow: {
            ...cfg.tapflow,
            relayUrl: 'http://evil.example:1',
          } as LoadedConfig['tapflow'],
        },
        'local',
      ).kind,
    ).toBe('env_not_trusted');
    expect(
      refusal(
        parseConfig(
          {
            defaultEnv: 'local',
            envs: { local: { baseUrl: 'http://127.0.0.1:4200' } },
            profiles: { admin: {} },
            tapflow: TF,
          },
          root,
        ),
        'local',
      ).kind,
    ).toBe('env_not_trusted');
  });
});
