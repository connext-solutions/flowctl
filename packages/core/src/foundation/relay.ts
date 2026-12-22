/**
 * True for a variable name a Tapflow token may come from: upper-case letters, digits and `_`, starting with a letter.
 * The shape also keeps every object-prototype key (`__proto__`, `constructor`, `toString`, ...) out.
 */
export const isTokenEnvName = (name: string): boolean =>
  /^[A-Z][A-Z0-9_]{0,127}$/.test(name);

/**
 * The value of the token variable `name` in `env`, read only from `env`'s own properties.
 *
 * @param env pass `process.env`; it is a parameter so core never reads the process environment for a token itself.
 * @returns the value, or `undefined` when the variable is absent, not a string or empty.
 * @example readTokenEnv(cfg.tokenEnv, process.env)
 */
export function readTokenEnv(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (!Object.hasOwn(env, name)) return undefined;
  const v = env[name];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

const MAX_RELAY_LENGTH = 256;
const RELAY_SHAPE = /^(?:wss?|https?):\/\/[^/]+\/?$/i;
const BAD_CHARS = /[\s\\?#]/u;
const hasControl = (s: string): boolean =>
  [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const EMBEDDED_V4 = /^\[::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/;

/** An IPv4 address held in an IPv6 literal (`[::ffff:a00:5]`) as dotted decimal; any other host unchanged. */
const unmapped = (hostname: string): string => {
  const m = EMBEDDED_V4.exec(hostname);
  if (m === null) return hostname;
  const hi = parseInt(m[1] ?? '0', 16);
  const lo = parseInt(m[2] ?? '0', 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
};

const refusedHost = (h: string): boolean =>
  h === '' ||
  h === '[::]' ||
  h === '0.0.0.0' ||
  h.startsWith('169.254.') ||
  (!h.startsWith('[') &&
    h.split('.').some((l) => l === '' || l.startsWith('-')));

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
 * An unspecified (`0.0.0.0`, `[::]`) or link-local (`169.254.0.0/16`) address and a host with an empty label are refused.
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
