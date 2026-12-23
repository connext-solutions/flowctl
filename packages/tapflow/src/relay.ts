import { TapflowUploadError, TapflowRunError } from './errors.js';

/** Both forms of one relay address: Tapflow's CLI takes the WebSocket form, the build API the HTTP form. */
export type RelayAddress = { readonly http: string; readonly ws: string };

const PROTOCOLS = new Map([
  ['ws:', ['http:', 'ws:']],
  ['wss:', ['https:', 'wss:']],
  ['http:', ['http:', 'ws:']],
  ['https:', ['https:', 'wss:']],
]);

/** True when `text` holds a control character (C0 or DEL). */
export function hasControl(text: string): boolean {
  // oxlint-disable-next-line no-control-regex -- detecting control characters is the point
  return /[\u0000-\u001f\u007f]/.test(text);
}

/** True for an integer number of milliseconds a timer can hold: 1 to 2^31-1. */
export function isTimerMs(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 2 ** 31 - 1
  );
}

/** Build ids and the like: a safe, short token that cannot be read as an option. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** The shortest token accepted; real `tflw_pat_` tokens are much longer. */
export const MIN_TOKEN_LENGTH = 16;
/** The longest token accepted. */
export const MAX_TOKEN_LENGTH = 512;

/**
 * True when `token` can be used: {@link MIN_TOKEN_LENGTH} to {@link MAX_TOKEN_LENGTH} characters, with no white space,
 * separator, combining mark, control or format character (so it cannot be woven into text unnoticed).
 */
export function isUsableToken(token: string): boolean {
  return (
    token.length >= MIN_TOKEN_LENGTH &&
    token.length <= MAX_TOKEN_LENGTH &&
    !/[\s\p{Z}\p{M}\p{Cc}\p{Cf}]/u.test(token)
  );
}

/**
 * True for a secret a caller may list for masking: 8 to {@link MAX_TOKEN_LENGTH} characters with no white
 * space, separator, combining mark, control or format character.
 */
export function isUsableSecret(secret: string): boolean {
  return (
    secret.length >= 8 &&
    secret.length <= MAX_TOKEN_LENGTH &&
    !/[\s\p{Z}\p{M}\p{Cc}\p{Cf}]/u.test(secret)
  );
}

/** Message of every error that refuses a token; it never echoes the token. */
export const TOKEN_REFUSED =
  'The Tapflow token is too short, too long, or holds white space, control or invisible characters; pass it exactly as issued.';

/**
 * Parses a relay URL into its HTTP and WebSocket forms.
 *
 * @remarks Plain `http:` and `ws:` are accepted: a relay on a LAN is the normal case, but then the token and the
 * build travel in cleartext on that network. Userinfo, a path, a query and a
 * fragment are refused, as are backslashes, whitespace and control characters so a credential can never ride in the URL.
 * @throws {TapflowRunError | TapflowUploadError} `invalid_input` when the URL is unusable; `as` picks the class.
 */
export function relayAddress(
  relayUrl: string,
  as: 'upload' | 'run',
): RelayAddress {
  const fail = (why: string): never => {
    const message = `Invalid Tapflow relay URL: ${why}. Use ws://host:port or wss://host, with no credentials.`;
    if (as === 'upload') throw new TapflowUploadError('invalid_input', message);
    throw new TapflowRunError('invalid_input', message);
  };
  if (/[?#]/.test(relayUrl)) return fail('it has a query or fragment');
  if (/[\\\s]/.test(relayUrl) || hasControl(relayUrl))
    return fail('it holds a backslash, whitespace or a control character');
  let url: URL;
  try {
    url = new URL(relayUrl);
  } catch {
    return fail('not a URL');
  }
  const forms = PROTOCOLS.get(url.protocol);
  if (forms === undefined)
    return fail('protocol must be ws, wss, http or https');
  if (url.username !== '' || url.password !== '')
    return fail('it carries credentials');
  if (url.search !== '' || url.hash !== '')
    return fail('it has a query or fragment');
  if (url.pathname !== '/') return fail('it has a path');
  const [http, ws] = forms;
  return { http: `${http}//${url.host}`, ws: `${ws}//${url.host}` };
}
