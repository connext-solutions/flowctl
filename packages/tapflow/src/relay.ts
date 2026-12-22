import { cleanText, type CleanOptions } from './clean-text.js';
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

/** The spellings of a secret that a log line may carry: raw, URL-encoded, JSON-escaped, base64 and hex. */
export function secretForms(secret: string): string[] {
  if (secret === '') return [];
  const base64 = Buffer.from(secret).toString('base64');
  const hex = Buffer.from(secret).toString('hex');
  const forms = new Set([
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
    base64,
    base64.replace(/=+$/, ''),
    base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    hex,
    hex.toUpperCase(),
  ]);
  return [...forms].filter((form) => form !== '');
}

const MIN_PREFIX = 6;

function maskForm(text: string, form: string): string {
  const min = Math.min(MIN_PREFIX, form.length);
  const head = form.slice(0, min);
  let at = text.indexOf(head);
  if (at === -1) return text;
  let out = '';
  let from = 0;
  while (at !== -1) {
    out += `${text.slice(from, at)}***`;
    let j = min;
    while (j < form.length && text[at + j] === form[j]) j += 1;
    from = at + j;
    at = text.indexOf(head, from);
  }
  return out + text.slice(from);
}

/**
 * Masks the secret in `text` with `***`: every form of {@link secretForms}, and every run that starts with at
 * least the first 6 characters of a form (a truncated token) wherever it occurs, extended as far as it keeps
 * matching.
 *
 * @remarks The text is first passed through `cleanText`, so control characters, ANSI sequences and zero-width
 * characters interleaved into the token cannot hide it. Linear per form. Base64 matches only at the start of
 * an encoded value; a base64 string that embeds the secret at another byte offset is not recognised. A suffix
 * of the token on its own is not masked.
 */
export function redact(
  text: string,
  secret: string,
  options: CleanOptions = {},
): string {
  let out = cleanText(text, options);
  for (const form of secretForms(secret)) out = maskForm(out, form);
  return out;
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
