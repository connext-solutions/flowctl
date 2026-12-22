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

/** Replaces every occurrence of the secret in `text` with `***`. */
export function redact(text: string, secret: string): string {
  return secret === '' ? text : text.split(secret).join('***');
}

/**
 * Parses a relay URL into its HTTP and WebSocket forms.
 *
 * @remarks Plain `http:` and `ws:` are accepted: a relay on a LAN is the normal case. Userinfo, a query and a
 * fragment are refused so a credential can never ride in the URL.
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
  const base = url.pathname.replace(/\/+$/, '');
  const [http, ws] = forms;
  return {
    http: `${http}//${url.host}${base}`,
    ws: `${ws}//${url.host}${base}`,
  };
}
