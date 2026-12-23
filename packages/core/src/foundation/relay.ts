import { hasHiddenChars } from './hidden.js';

/**
 * True for a variable name a Tapflow token may come from: `TAPFLOW_` and then upper-case letters, digits and `_` (at most 128 characters).
 * The shape also keeps every object-prototype key (`__proto__`, `constructor`, `toString`, ...) out.
 */
export const isTokenEnvName = (name: string): boolean =>
  /^TAPFLOW_[A-Z0-9_]{1,119}$/.test(name);

/**
 * The value of the token variable `name` in `env`, read only from `env`'s own properties.
 *
 * @param env pass `process.env`; it is a parameter so core never reads the process environment for a token itself.
 * @returns the value, or `undefined` when the variable is absent, not a string, empty, or holds a control character
 *   (a CR, LF or NUL would break a header or a handshake it is put in).
 * @example readTokenEnv(cfg.tokenEnv, process.env)
 */
export function readTokenEnv(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const state = tokenEnvState(name, env);
  return state.kind === 'set' ? state.value : undefined;
}

/** What {@link tokenEnvState} found: nothing, a value that must not be used (with the reason), or the value. */
export type TokenEnvState =
  | { kind: 'unset' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'set'; value: string };

/** The shortest and the longest token a relay accepts; the same limits as the Tapflow package's `isUsableToken`. */
export const TOKEN_LENGTH = { min: 16, max: 512 } as const;

/**
 * Like {@link readTokenEnv}, but says why there is no value, so a runner can tell "not set" from "set but unusable".
 * A value is usable under the rules of the Tapflow package's `isUsableToken`: 16 to 512 characters, with no white
 * space, separator (`\p{Z}`), combining mark (`\p{M}`), control (`\p{Cc}`) or format (`\p{Cf}`) character.
 *
 * @returns `invalid` with a short reason that never holds the value.
 */
export function tokenEnvState(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): TokenEnvState {
  if (!Object.hasOwn(env, name)) return { kind: 'unset' };
  const v = env[name];
  if (typeof v !== 'string' || v === '') return { kind: 'unset' };
  const bad = (reason: string): TokenEnvState => ({ kind: 'invalid', reason });
  if (v.length < TOKEN_LENGTH.min) return bad('too short');
  if (v.length > TOKEN_LENGTH.max) return bad('too long');
  if (/[\s\p{Z}]/u.test(v)) return bad('contains whitespace');
  if (/\p{M}/u.test(v)) return bad('contains a combining mark');
  if (/\p{Cc}/u.test(v)) return bad('contains a control character');
  if (/\p{Cf}/u.test(v)) return bad('contains a format character');
  return { kind: 'set', value: v };
}

const MAX_RELAY_LENGTH = 256;
const RELAY_SHAPE = /^(?:wss?|https?):\/\/[^/]+\/?$/i;
const BAD_CHARS = /[\s\\?#]/u;
const MAPPED_V4 = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/;

/** An IPv4 address held in an IPv4-mapped IPv6 literal (`[::ffff:a00:5]`, only that form) as dotted decimal; any other host unchanged. */
const unmapped = (hostname: string): string => {
  const m = MAPPED_V4.exec(hostname);
  if (m === null) return hostname;
  const hi = parseInt(m[1] ?? '0', 16);
  const lo = parseInt(m[2] ?? '0', 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
};

const V4 = /^(\d+)\.(\d+)\.\d+\.\d+$/;
const REFUSED_V6 = [
  /^\[::[0-9a-f]{1,4}(?::[0-9a-f]{1,4})?\]$/,
  /^\[64:ff9b:/,
  /^\[2002:/,
  /^\[::ffff:0:/,
  /^\[fe[89ab][0-9a-f]:/,
  /^\[f[cd][0-9a-f]{2}:/,
  /^\[ff[0-9a-f]{2}:/,
  /^\[fe[c-f][0-9a-f]:/,
  /^\[100::/,
  /^\[100:(?:0:){3}/,
  /^\[2001::/,
  /^\[2001:0:/,
  /^\[2001:db8:/,
];

/**
 * True for a host a relay may never be: empty, unspecified, `0.0.0.0/8`, link-local `169.254.0.0/16`, multicast and
 * reserved `224.0.0.0/3`, an IPv6 literal that embeds an IPv4 address or is link-local, unique-local, multicast, NAT64
 * (`64:ff9b::/96`), 6to4 (`2002::/16`), SIIT (`::ffff:0:0:0/96`), site-local (`fec0::/10`), discard (`100::/64`), Teredo
 * (`2001::/32`) or documentation (`2001:db8::/32`); only `[::1]` of the `::` forms stays. A host with an
 * empty label or a label starting with `-` is refused too.
 */
const refusedHost = (h: string): boolean => {
  if (h === '' || h === '[::]') return true;
  if (h === '[::1]') return false;
  const v4 = V4.exec(h);
  if (v4 !== null) {
    const a = Number(v4[1]);
    return a === 0 || a >= 224 || (a === 169 && v4[2] === '254');
  }
  if (h.startsWith('[')) return REFUSED_V6.some((re) => re.test(h));
  return h.split('.').some((l) => l === '' || l.startsWith('-'));
};

/** A relay URL in the one form consumers may use, and the origin the trust store compares it by. */
export interface ParsedRelay {
  /** `scheme://host[:port]` with the scheme kept (`ws`, `wss`, `http`, `https`), lowercase host, no trailing dot. */
  url: string;
  /** The same host as an `http` or `https` origin: `ws` counts as `http` and `wss` as `https`; default ports dropped. */
  origin: string;
  /**
   * Lowercase host without port and without a trailing dot; an IPv6 literal keeps its brackets, and an IPv4 address
   * written as an IPv6 literal is dotted decimal.
   */
  hostname: string;
  secure: boolean;
}

/**
 * Parses a Tapflow relay URL: `ws`, `wss`, `http` or `https`, a host and an optional port, nothing else (no user,
 * password, path beyond `/`, query, hash, backslash, whitespace or control character; at most 256 characters).
 * Port 0 and the hosts {@link refusedHost} lists are refused.
 *
 * @returns the canonical form, or `undefined` for anything else.
 */
export function parseRelay(raw: string): ParsedRelay | undefined {
  if (
    raw.length > MAX_RELAY_LENGTH ||
    BAD_CHARS.test(raw) ||
    hasHiddenChars(raw)
  )
    return undefined;
  if (!RELAY_SHAPE.test(raw)) return undefined;
  try {
    const u = new URL(raw);
    if (
      u.username !== '' ||
      u.password !== '' ||
      u.pathname !== '/' ||
      u.port === '0'
    )
      return undefined;
    const hostname = unmapped(u.hostname.toLowerCase().replace(/\.$/, ''));
    if (refusedHost(hostname)) return undefined;
    const host = u.port === '' ? hostname : `${hostname}:${u.port}`;
    const secure = u.protocol === 'wss:' || u.protocol === 'https:';
    return {
      url: `${u.protocol}//${host}`,
      origin: `${secure ? 'https' : 'http'}://${host}`,
      hostname,
      secure,
    };
  } catch {
    return undefined;
  }
}

/**
 * The key two origins are compared by when they must not be the same service: {@link canonicalOrigin}, with every
 * loopback host (`localhost`, `127.0.0.0/8`, `[::1]`) written `loopback`, so `localhost:4200`, `127.0.0.2:4200` and
 * `[::1]:4200` meet, and so do `*.localhost` (RFC 6761) and `localhost.localdomain`. The port still counts, and
 * `ws`/`http` and `wss`/`https` are one scheme each. A DNS name that merely resolves to loopback, and the LAN address of
 * this machine, are not collapsed.
 */
export const originKey = (origin: string): string =>
  canonicalOrigin(origin).replace(
    /^(https?:\/\/)(?:(?:[a-z0-9-]+\.)*localhost(?:\.localdomain)?|127(?:\.\d{1,3}){3}|\[::1\])(?=:|$)/,
    '$1loopback',
  );

/**
 * `origin` in the form the trust store compares relays by: through {@link parseRelay}, so a trailing dot, an IPv4-mapped
 * IPv6 literal and a default port read the same. A value it does not parse stays as it is.
 */
export const canonicalOrigin = (origin: string): string =>
  parseRelay(origin)?.origin ?? origin;
