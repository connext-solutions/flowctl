import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../../src/index.js';
import {
  canonicalOrigin,
  parseRelay,
  readTokenEnv,
} from '../../src/foundation/index.js';
import { TapflowSchema } from '../../src/config/index.js';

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
    ['a dot-leading flow glob', { flows: ['.*/x.yaml'] }],
    ['a ? dot glob', { flows: ['.?/x.yaml'] }],
    ['a dotfile flow', { flows: ['.env.yaml'] }],
    ['a hidden directory flow', { flows: ['.aws/creds.yaml'] }],
    ['a star-only flow', { flows: ['*'] }],
    ['a double-star flow', { flows: ['**'] }],
    ['a glued double-star flow', { flows: ['a**b/x.yaml'] }],
    ['a .git flow', { flows: ['.git/x.yaml'] }],
    ['a hidden directory flow', { flows: ['a/.hidden/x.yaml'] }],
    ['three double-stars', { flows: ['**/**/**/x.yaml'] }],
    ['a star-dot-star flow', { flows: ['*.*'] }],
    ['a non-yaml flow', { flows: ['mobile/login.txt'] }],
    ['an .env* flow', { flows: ['.env*'] }],
    ['a zero-width char in a flow', { flows: ['a\u200bb.yaml'] }],
    [
      'a bidi override in a build path',
      { build: { path: 'a\u202eb.apk', platform: 'ios' } },
    ],
    ['a line separator in a flow', { flows: ['a\u2028b.yaml'] }],
    [
      'a C1 control in a build path',
      { build: { path: 'a\u0085b.apk', platform: 'ios' } },
    ],
    ['a variation selector in a flow', { flows: ['a\ufe0fb.yaml'] }],
    [
      'a private-use char in a build path',
      { build: { path: 'a\ue000b.apk', platform: 'ios' } },
    ],
    ['a zero-width char in the relay', { relayUrl: 'http://ho\u200bst:4000' }],
    ['port 0', { relayUrl: 'http://192.168.1.20:0' }],
    ['a bad env name', { allowedEnvs: ['Local'] }],
    [
      'too many envs',
      { allowedEnvs: Array.from({ length: 17 }, (_, i) => `e${i}`) },
    ],
  ])('rejects %s', (_n, patch) => {
    expect(() => parse(patch)).toThrow(ConfigError);
  });
});

describe('oversized input is rejected before any other check', () => {
  it.each([
    ['tokenEnv', { tokenEnv: 'A'.repeat(5_000_000) }],
    ['device', { device: 'a'.repeat(5_000_000) }],
    ['relayUrl', { relayUrl: `http://${'a'.repeat(5_000_000)}` }],
    [
      'build.path',
      { build: { path: `${'a'.repeat(5_000_000)}.apk`, platform: 'ios' } },
    ],
    ['a flow', { flows: ['a'.repeat(5_000_000)] }],
  ])('%s yields one issue', (_n, patch) => {
    const r = TapflowSchema.safeParse({ ...TF, ...patch });
    expect(r.success).toBe(false);
    expect(r.error?.issues).toHaveLength(1);
    expect(r.error?.issues[0]?.code).toBe('too_big');
  });
});

describe('accepted flows', () => {
  it.each([
    'mobile/*.yaml',
    'a/b/login.yml',
    '*/x.YAML',
    'flow?.yaml',
    '.tapflow/flows/*.yaml',
    '.maestro/**/*.yaml',
    'flows/**/*.yaml',
  ])('accepts %s', (f) => {
    expect(parse({ flows: [f] }).tapflow?.flows).toEqual([f]);
  });
});

describe('NFC', () => {
  it('normalises a build path and a flow instead of refusing them', () => {
    const c = parse({
      build: { path: 'e\u0301.apk', platform: 'ios' },
      flows: ['e\u0301/*.yaml'],
    });
    expect(c.tapflow?.build?.path).toBe('\u00e9.apk');
    expect(c.tapflow?.flows).toEqual(['\u00e9/*.yaml']);
  });
});

describe('relay hosts of the later ranges (L7)', () => {
  it.each([
    'https://[fec0::1]',
    'https://[100::1]',
    'https://[2001::1]',
    'https://[2001:0:4136::1]',
    'https://[2001:db8::1]',
    'https://ho\ufe0fst.example.com',
  ])('refuses %s', (relay) => {
    expect(parseRelay(relay)).toBeUndefined();
  });
});

describe('relay hosts that are refused or kept apart', () => {
  it.each([
    'http://[::a00:5]',
    'http://[::7f00:1]',
    'http://[::127.0.0.1]',
    'https://[64:ff9b::a00:5]',
    'https://[2002:a00:5::1]',
    'https://[::ffff:0:a00:5]',
    'https://[fe80::1]',
    'https://[febf::1]',
    'https://[fc00::1]',
    'https://[fd12::1]',
    'https://[ff02::1]',
    'https://0.1.2.3',
    'https://224.0.0.1',
    'https://239.255.255.255',
    'https://255.255.255.255',
    'https://[::ffff:0:5]',
    'https://[::1:2]',
  ])('refuses %s', (relay) => {
    expect(parseRelay(relay)).toBeUndefined();
  });

  it('keeps loopback [::1], and real IPv6 never becomes IPv4', () => {
    expect(parseRelay('http://[::1]:4000')?.hostname).toBe('[::1]');
    expect(parseRelay('https://[2a00:1450::1:2]')?.hostname).toBe(
      '[2a00:1450::1:2]',
    );
    expect(parseRelay('https://[2a00:1450::a00:5]')?.hostname).toBe(
      '[2a00:1450::a00:5]',
    );
  });

  it('canonicalises origins the way the store compares them', () => {
    expect(canonicalOrigin('http://a.com.:4000')).toBe('http://a.com:4000');
    expect(canonicalOrigin('http://[::ffff:a00:5]:4000')).toBe(
      'http://10.0.0.5:4000',
    );
    expect(canonicalOrigin('not an origin')).toBe('not an origin');
  });
});

describe('readTokenEnv', () => {
  it.each([
    ['a plain value', 'abc', 'abc'],
    ['an empty value', '', undefined],
    ['a CR', 'a\rb', undefined],
    ['a LF', 'a\nb', undefined],
    ['a NUL', 'a\u0000b', undefined],
    ['a C1 control', 'a\u0085b', undefined],
  ])('%s', (_n, value, out) => {
    expect(readTokenEnv('T', { T: value })).toBe(out);
  });

  it('reads only own properties', () => {
    expect(readTokenEnv('toString', {})).toBeUndefined();
    expect(readTokenEnv('MISSING', {})).toBeUndefined();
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
