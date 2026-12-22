import { cleanText, isInvisible, type CleanOptions } from './clean-text.js';
import { TapflowRunError } from './errors.js';

const WINDOW = 8;
const HEAD = 6;

type Hit = { readonly form: string; readonly offset: number };
type Matcher = {
  readonly windows: Map<string, Hit[]>;
  readonly lengths: number[];
  readonly starts: Set<number>;
};

function fullwidth(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out +=
      code >= 0x21 && code <= 0x7e ? String.fromCodePoint(code + 0xfee0) : char;
  }
  return out;
}

function entities(text: string, radix: 10 | 16): string {
  let out = '';
  for (const char of text)
    out += `&#${radix === 16 ? 'x' : ''}${(char.codePointAt(0) ?? 0).toString(radix)};`;
  return out;
}

function base64Forms(secret: string): string[] {
  const bytes = Buffer.from(secret);
  const forms: string[] = [];
  for (const [pad, skip] of [
    [0, 0],
    [1, 2],
    [2, 3],
  ] as const) {
    const standard = Buffer.concat([Buffer.alloc(pad), bytes])
      .toString('base64')
      .replace(/=+$/, '')
      .slice(skip);
    forms.push(standard, standard.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  return forms;
}

/**
 * The spellings of a secret that a log line may carry: raw, URL-encoded (both cases of the hex digits),
 * JSON-escaped, base64 at the three byte offsets (standard and URL-safe, unpadded), hex in both cases, the
 * full-width form, and HTML numeric entities (hex and decimal). The text without invisible characters is
 * included too.
 */
export function secretForms(secret: string): string[] {
  if (secret === '') return [];
  const plain = cleanText(secret);
  const url = encodeURIComponent(secret);
  const hex = Buffer.from(secret).toString('hex');
  const forms = new Set([
    secret,
    plain,
    url,
    url.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
    JSON.stringify(secret).slice(1, -1),
    ...base64Forms(secret),
    hex,
    hex.toUpperCase(),
    fullwidth(secret),
    entities(secret, 16),
    entities(secret, 10),
  ]);
  return [...forms].filter((form) => form !== '');
}

function buildMatcher(secrets: readonly string[]): Matcher {
  const windows = new Map<string, Hit[]>();
  const add = (form: string, offset: number, length: number): void => {
    const key = form.slice(offset, offset + length);
    const list = windows.get(key);
    if (list === undefined) windows.set(key, [{ form, offset }]);
    else list.push({ form, offset });
  };
  for (const form of secrets.flatMap(secretForms)) {
    if (form.length <= WINDOW) add(form, 0, form.length);
    else {
      for (let s = 0; s + WINDOW <= form.length; s += 1) add(form, s, WINDOW);
      add(form, 0, HEAD);
    }
  }
  const lengths = [...new Set([...windows.keys()].map((k) => k.length))];
  const starts = new Set([...windows.keys()].map((k) => k.charCodeAt(0)));
  return { windows, lengths, starts };
}

const MAX_CACHED = 8;
/** The most secrets a caller lists (`summarize` adds the run's token on top: one more is accepted). */
export const MAX_SECRETS = 8;
const cache = new Map<string, Matcher>();

function matcherFor(secrets: readonly string[]): Matcher {
  const key = JSON.stringify(secrets);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const matcher = buildMatcher(secrets);
  if (cache.size >= MAX_CACHED) {
    const oldest = cache.keys().next();
    if (oldest.done !== true) cache.delete(oldest.value);
  }
  cache.set(key, matcher);
  return matcher;
}

const MARK = /\p{M}|\p{Cf}|\s/u;

function ignorable(code: number, char: string): boolean {
  if (code <= 0x20 || isInvisible(code)) return true;
  return code >= 0xa0 && MARK.test(char);
}

type Squeezed = { readonly chars: string; readonly map: Uint32Array };

function squeeze(text: string): Squeezed {
  const map = new Uint32Array(text.length);
  const parts: string[] = [];
  let kept = 0;
  let runFrom = -1;
  for (let i = 0; i < text.length; i += 1) {
    const drop = ignorable(text.charCodeAt(i), text[i] ?? '');
    if (drop) {
      if (runFrom !== -1) parts.push(text.slice(runFrom, i));
      runFrom = -1;
    } else {
      if (runFrom === -1) runFrom = i;
      map[kept] = i;
      kept += 1;
    }
  }
  if (runFrom !== -1) parts.push(text.slice(runFrom));
  return { chars: parts.join(''), map };
}

function extent(
  chars: string,
  at: number,
  floor: number,
  matcher: Matcher,
): [number, number] | undefined {
  let from = at;
  let to = -1;
  for (const length of matcher.lengths) {
    if (at + length > chars.length) continue;
    const hits = matcher.windows.get(chars.slice(at, at + length));
    if (hits === undefined) continue;
    for (const { form, offset } of hits) {
      let end = at + length;
      let k = offset + length;
      while (end < chars.length && k < form.length && chars[end] === form[k]) {
        end += 1;
        k += 1;
      }
      let begin = at;
      let o = offset;
      while (begin > floor && o > 0 && chars[begin - 1] === form[o - 1]) {
        begin -= 1;
        o -= 1;
      }
      from = Math.min(from, begin);
      to = Math.max(to, end);
    }
  }
  return to === -1 ? undefined : [from, to];
}

function mask(text: string, matcher: Matcher): string {
  const { chars, map } = squeeze(text);
  let out = '';
  let copied = 0;
  let floor = 0;
  let i = 0;
  while (i < chars.length) {
    const found = matcher.starts.has(chars.charCodeAt(i))
      ? extent(chars, i, floor, matcher)
      : undefined;
    if (found === undefined) {
      i += 1;
      continue;
    }
    const [from, to] = found;
    const start = Math.max(map[from] ?? 0, copied);
    out += `${text.slice(copied, start)}***`;
    copied = (map[to - 1] ?? 0) + 1;
    floor = to;
    i = to;
  }
  return out + text.slice(copied);
}

/**
 * Masks the secret in `text` with `***`.
 *
 * @throws {TapflowRunError} `invalid_input` for an empty secret: masking with nothing to mask is a bug in the
 * caller, never a silent pass-through.
 * @remarks It covers an ACCIDENTAL echo of the token, not a deliberate disguise. Not recognised: a lower-cased
 * token, `+` for a space, double URL-encoding, all-percent encoding of every character, `\\uXXXX`, `\\xNN` and
 * `0x` escapes, colon- or comma-separated hex or decimal lists, zero-padded or named entities, ROT13, reversed
 * text, separators other than white space and combining marks, and a token split between two streams.
 *
 * Two passes: on the raw text first (so an escape sequence in front of the token cannot swallow its
 * head), then on the cleaned text (`cleanText`: control characters, ANSI, zero-width characters removed). Each
 * pass ignores white space, control characters and combining marks between characters, so a token woven with
 * them is still found. Every spelling of {@link secretForms} is masked, and so is every run of at least 8
 * characters taken from anywhere in a spelling (a truncated token, or the middle of one), extended in both
 * directions as far as it keeps matching; the first 6 characters alone are masked too. Linear in the text.
 *
 * Limits: a piece of fewer than 8 characters that is not a prefix, a token split between two streams (each
 * stream is masked on its own), base64 of data that holds the token at an unusual alignment together with
 * other bytes beyond the three offsets, and other encodings (ROT13, reversed text) are not recognised.
 */
export function redact(
  text: string,
  secret: string,
  options: CleanOptions = {},
): string {
  return redactAll(text, [secret], options);
}

/**
 * Masks several secrets in one pass: as {@link redact}, with the windows of every secret in one matcher.
 *
 * @remarks The matcher is cached per list of secrets (the last 8 lists), so masking thousands of strings with
 * the same secrets builds it once. At most {@link MAX_SECRETS} secrets plus one (the run's token).
 * @throws {TapflowRunError} `invalid_input` for no secret, an empty one, or more than {@link MAX_SECRETS} + 1.
 */
export function redactAll(
  text: string,
  secrets: readonly string[],
  options: CleanOptions = {},
): string {
  if (secrets.length === 0 || secrets.some((secret) => secret === ''))
    throw new TapflowRunError(
      'invalid_input',
      'Masking needs at least one non-empty secret; an empty one would leave the text unmasked.',
    );
  if (secrets.length > MAX_SECRETS + 1)
    throw new TapflowRunError(
      'invalid_input',
      `Give at most ${MAX_SECRETS + 1} secrets to mask.`,
    );
  const matcher = matcherFor(secrets);
  return mask(cleanText(mask(text, matcher), options), matcher);
}

/**
 * Returns `text` unchanged when it is clean, or a fixed message when it held the secret or any control
 * character. Use it for text that comes from a library or a process, which may echo what it was given.
 */
export function safeReason(text: string, secret: string): string {
  return redact(text, secret) === text
    ? text
    : '(details withheld: the message held the token or control characters)';
}
