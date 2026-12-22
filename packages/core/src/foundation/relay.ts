const FORBIDDEN_NAMES: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * True for a variable name a Tapflow token may come from: an exact shell name that is not an object-prototype key
 * (`__proto__`, `constructor` and `prototype` pass the identifier pattern but read inherited properties).
 */
export const isTokenEnvName = (name: string): boolean =>
  /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) && !FORBIDDEN_NAMES.has(name);

const MAX_RELAY_LENGTH = 256;
const RELAY_SHAPE = /^(?:wss?|https?):\/\/[^/]+\/?$/i;
const BAD_CHARS = /[\s\\?#]/u;
const hasControl = (s: string): boolean =>
  [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

/** A relay URL in the one form consumers may use, and the origin the trust store compares it by. */
export interface ParsedRelay {
  /** `scheme://host[:port]` with the scheme kept (`ws`, `wss`, `http`, `https`), lowercase host, no trailing dot. */
  url: string;
  /** The same host as an `http` or `https` origin: `ws` counts as `http` and `wss` as `https`; default ports dropped. */
  origin: string;
  /** Lowercase host without port and without a trailing dot; an IPv6 literal keeps its brackets. */
  hostname: string;
  secure: boolean;
}

/**
 * Parses a Tapflow relay URL: `ws`, `wss`, `http` or `https`, a host and an optional port, nothing else (no user,
 * password, path beyond `/`, query, hash, backslash, whitespace or control character; at most 256 characters).
 *
 * @returns the canonical form, or `undefined` for anything else.
 */
export function parseRelay(raw: string): ParsedRelay | undefined {
  if (raw.length > MAX_RELAY_LENGTH || BAD_CHARS.test(raw) || hasControl(raw))
    return undefined;
  if (!RELAY_SHAPE.test(raw)) return undefined;
  try {
    const u = new URL(raw);
    if (u.username !== '' || u.password !== '' || u.pathname !== '/')
      return undefined;
    const hostname = u.hostname.toLowerCase().replace(/\.$/, '');
    if (hostname === '') return undefined;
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
