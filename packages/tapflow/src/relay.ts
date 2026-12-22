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

/** Removes ANSI escape sequences and control characters from text that came from the network or a child. */
export function stripControl(text: string): string {
  return (
    text
      // oxlint-disable-next-line no-control-regex -- stripping escape sequences is the point
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
  );
}

/** The spellings of a secret that a log line may carry: raw, URL-encoded, JSON-escaped and base64 forms. */
export function secretForms(secret: string): string[] {
  if (secret === '') return [];
  const base64 = Buffer.from(secret).toString('base64');
  const forms = new Set([
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
    base64,
    base64.replace(/=+$/, ''),
    base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  ]);
  return [...forms]
    .filter((form) => form !== '')
    .sort((a, b) => b.length - a.length);
}

/**
 * Replaces every occurrence of the secret, in any form of {@link secretForms}, with `***`.
 *
 * @remarks Base64 matches only the secret at the start of an encoded value; a base64 string that embeds the
 * secret at another byte offset is not recognised. The token is never encoded by this package, so this is a
 * best effort for what a child might print.
 */
export function redact(text: string, secret: string): string {
  let out = text;
  for (const form of secretForms(secret)) out = out.split(form).join('***');
  return out;
}

/** Replaces a trailing partial secret (a proper prefix of any form) at the end of `text` with `***`. */
export function redactTrailingPrefix(text: string, secret: string): string {
  for (const form of secretForms(secret))
    for (let k = form.length - 1; k >= 4; k -= 1)
      if (text.endsWith(form.slice(0, k))) return `${text.slice(0, -k)}***`;
  return text;
}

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
