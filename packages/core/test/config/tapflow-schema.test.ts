import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../../src/index.js';
import { parseRelay } from '../../src/foundation/index.js';

const BASE = {
  defaultEnv: 'local',
  envs: { local: { baseUrl: 'http://127.0.0.1:4200' } },
  profiles: { admin: {} },
};
const TF = {
  relayUrl: 'ws://192.168.1.20:4000',
  tokenEnv: 'TAPFLOW_TOKEN',
  device: 'iPhone 15',
};

const parse = (patch: Record<string, unknown>) =>
  parseConfig({ ...BASE, tapflow: { ...TF, ...patch } }, '/r');

describe('tapflow config block', () => {
  it('is absent by default and fills defaults', () => {
    expect(parseConfig(BASE, '/r').tapflow).toBeUndefined();
    const c = parse({});
    expect(c.tapflow?.allowedEnvs).toEqual(['local', 'staging']);
    expect(c.tapflow?.build).toBeUndefined();
    expect(c.tapflow?.flows).toBeUndefined();
  });

  it('accepts overrides', () => {
    const c = parse({
      allowedEnvs: ['local'],
      build: { path: 'app/App.app.zip', platform: 'android' },
      flows: ['mobile/*.yaml'],
      device: 'Pixel_8 (API 34)',
    });
    expect(c.tapflow?.allowedEnvs).toEqual(['local']);
    expect(c.tapflow?.build?.platform).toBe('android');
  });

  it.each(['a.app.zip', 'a/b.tar.gz', 'a.TGZ', 'out/app.apk'])(
    'accepts the build file %s',
    (path) => {
      expect(
        parse({ build: { path, platform: 'ios' } }).tapflow?.build?.path,
      ).toBe(path);
    },
  );

  it.each([
    ['userinfo', { relayUrl: 'http://u:p@host:4000' }],
    ['ftp scheme', { relayUrl: 'ftp://host:4000' }],
    ['a path', { relayUrl: 'http://host:4000/api' }],
    ['a query', { relayUrl: 'http://host:4000?x=1' }],
    ['a hash', { relayUrl: 'http://host:4000#x' }],
    ['a backslash', { relayUrl: 'http://host\\evil:4000' }],
    ['whitespace', { relayUrl: 'http://host :4000' }],
    ['a control char', { relayUrl: 'http://host\u0007:4000' }],
    ['a long URL', { relayUrl: `http://${'a'.repeat(300)}.com` }],
    ['a token value as tokenEnv', { tokenEnv: 'sk-abc 123' }],
    ['__proto__ as tokenEnv', { tokenEnv: '__proto__' }],
    ['constructor as tokenEnv', { tokenEnv: 'constructor' }],
    ['an unknown key', { token: 'x' }],
    ['a bad platform', { build: { path: 'a', platform: 'tizen' } }],
    ['a device that starts with -', { device: '--help' }],
    ['a device with a quote', { device: 'a"b' }],
    ['an empty device', { device: '' }],
    ['an absolute build path', { build: { path: '/etc', platform: 'ios' } }],
    ['a .. build path', { build: { path: '../x', platform: 'ios' } }],
    [
      'a nested .. build path',
      { build: { path: 'a/../../x', platform: 'ios' } },
    ],
    ['a backslash build path', { build: { path: 'a\\b', platform: 'ios' } }],
    ['a NUL build path', { build: { path: 'a\u0000b', platform: 'ios' } }],
    ['a drive build path', { build: { path: 'C:x', platform: 'ios' } }],
    ['an absolute flow', { flows: ['/abs/*.yaml'] }],
    ['a .. flow', { flows: ['a/../../b.yaml'] }],
    ['a flow starting with -', { flows: ['--config'] }],
    [
      'too many flows',
      { flows: Array.from({ length: 65 }, (_, i) => `f${i}`) },
    ],
    ['a long flow', { flows: ['a'.repeat(300)] }],
    ['a lower-case tokenEnv', { tokenEnv: 'tapflow_token' }],
    ['toString as tokenEnv', { tokenEnv: 'toString' }],
    ['hasOwnProperty as tokenEnv', { tokenEnv: 'hasOwnProperty' }],
    [
      'the config directory as build',
      { build: { path: '.', platform: 'ios' } },
    ],
    ['a dotfile build', { build: { path: '.env', platform: 'ios' } }],
    [
      'a dot directory build',
      { build: { path: '.git/config', platform: 'ios' } },
    ],
    [
      'a hidden segment build',
      { build: { path: 'a/.h/x.apk', platform: 'ios' } },
    ],
    ['a directory build', { build: { path: 'app/', platform: 'ios' } }],
    ['an ipa build', { build: { path: 'build/App.ipa', platform: 'ios' } }],
    [
      'a plain .app build',
      { build: { path: 'build/App.app', platform: 'ios' } },
    ],
    ['a wildcard build', { build: { path: 'app/*.apk', platform: 'android' } }],
    ['a brace flow', { flows: ['{..,a}/x'] }],
    ['a brace flow to an absolute path', { flows: ['{/etc,a}/passwd'] }],
    ['a bracket flow', { flows: ['a[b]'] }],
    ['an extglob flow', { flows: ['!(a)/x'] }],
    ['a flow with :', { flows: ['a:b'] }],
    ['a flow with |', { flows: ['a|b'] }],
    ['a flow with a control char', { flows: ['a\u0007b'] }],
    ['a flow segment ending in a dot', { flows: ['a./x'] }],
    ['a flow segment ending in a space', { flows: ['a /x'] }],
    ['a bad env name', { allowedEnvs: ['Local'] }],
    [
      'too many envs',
      { allowedEnvs: Array.from({ length: 17 }, (_, i) => `e${i}`) },
    ],
  ])('rejects %s', (_n, patch) => {
    expect(() => parse(patch)).toThrow(ConfigError);
  });
});

describe('parseRelay', () => {
  it.each([
    ['ws://H.Example.com.:80/', 'ws://h.example.com', 'http://h.example.com'],
    ['wss://h:443', 'wss://h', 'https://h'],
    ['wss://h:8443', 'wss://h:8443', 'https://h:8443'],
    ['http://h:80', 'http://h', 'http://h'],
    ['WS://[::1]:4000', 'ws://[::1]:4000', 'http://[::1]:4000'],
    [
      'https://relay.example.com',
      'https://relay.example.com',
      'https://relay.example.com',
    ],
  ])('canonicalises %s', (raw, url, origin) => {
    expect(parseRelay(raw)).toMatchObject({ url, origin });
  });

  it('keeps ws and http, wss and https apart only by the scheme, not by origin', () => {
    expect(parseRelay('ws://h:4000')?.origin).toBe(
      parseRelay('http://h:4000')?.origin,
    );
    expect(parseRelay('wss://h')?.origin).not.toBe(
      parseRelay('ws://h')?.origin,
    );
  });
});
