import { cleanText } from './clean-text.js';
import { bad } from './junit-types.js';

const MAX_TEXT = 500;
const MAX_TAG = 8 * 1024;
const MAX_ATTRS = 64;
const MAX_VALUE = 64 * 1024;
const LONG_VALUE = new Set(['message', 'type']);
const KEEP_VALUE = 2000;

const valueEnd = (name: string, from: number, end: number): number =>
  LONG_VALUE.has(name) ? Math.min(end, from + KEEP_VALUE) : end;
const MAX_REFERENCE = 10;
const KNOWN_ATTRS = new Set([
  'name',
  'classname',
  'time',
  'message',
  'type',
  'tests',
  'failures',
  'errors',
  'skipped',
]);
const NAMED = new Map([
  ['lt', '<'],
  ['gt', '>'],
  ['amp', '&'],
  ['quot', '"'],
  ['apos', "'"],
]);
export const isSpace = (code: number): boolean =>
  code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const isNameChar = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x5f ||
  code === 0x3a ||
  code === 0x2e ||
  code === 0x2d;

const isDigit = (code: number, hex: boolean): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (hex && ((code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66)));

function reference(ref: string): string | undefined {
  const named = NAMED.get(ref);
  if (named !== undefined) return named;
  if (ref[0] !== '#') return undefined;
  const hex = ref[1] === 'x';
  const digits = ref.slice(hex ? 2 : 1);
  if (digits === '' || digits.length > (hex ? 6 : 7)) return undefined;
  for (let i = 0; i < digits.length; i += 1)
    if (!isDigit(digits.charCodeAt(i), hex)) return undefined;
  const code = Number.parseInt(digits, hex ? 16 : 10);
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
    return '';
  return String.fromCodePoint(code);
}

/**
 * Decodes the five predefined and the numeric character references; anything else stays as written.
 *
 * @remarks Each `&` looks at most 10 characters ahead for its `;`, so the pass is linear.
 */
export function decode(text: string): string {
  let out = '';
  let from = 0;
  let at = text.indexOf('&');
  while (at !== -1) {
    let semi = -1;
    const limit = Math.min(text.length, at + MAX_REFERENCE + 1);
    for (let j = at + 1; j < limit; j += 1)
      if (text.charCodeAt(j) === 0x3b) {
        semi = j;
        break;
      }
    const rep = semi === -1 ? undefined : reference(text.slice(at + 1, semi));
    if (rep === undefined) {
      at = text.indexOf('&', at + 1);
      continue;
    }
    out += text.slice(from, at) + rep;
    from = semi + 1;
    at = text.indexOf('&', from);
  }
  return out + text.slice(from);
}

/** Longest `classname` that is read: a flow file path as given on the command line. */
export const MAX_CLASSNAME = 4096;

/**
 * A `classname` is compared as written, like a name: surrounding white space, control, bidi or invisible
 * characters (U+200C and U+200D aside) or more than {@link MAX_CLASSNAME} characters make the report
 * `malformed`. An empty one is the same as none.
 */
export function exactClassname(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (
    raw.length > MAX_CLASSNAME ||
    cleanText(raw, { keepJoiners: true }) !== raw ||
    raw.trim() !== raw
  )
    bad(
      'malformed',
      'A testcase classname is too long, or has surrounding white space, control or invisible characters.',
    );
  return raw;
}

export function clean(text: string): string {
  const plain = cleanText(text).trim();
  return plain.length > MAX_TEXT ? `${plain.slice(0, MAX_TEXT)}...` : plain;
}

/**
 * Reads the attributes of one tag: `name="value"` pairs, quotes required, separated by white space.
 *
 * @remarks A hand-written scanner, one pass over the tag (at most 8 KB). More than 64 attributes, a repeated
 * name, an unquoted value, or an upper-case spelling of a name this package reads (`FAILURES`) is
 * `malformed`, so a tolerant reader cannot be made to see a different report than a strict one.
 */
export function readAttrs(src: string): Map<string, string> {
  const found = new Map<string, string>();
  const n = src.length;
  let i = 0;
  for (;;) {
    while (i < n && isSpace(src.charCodeAt(i))) i += 1;
    if (i >= n) return found;
    const start = i;
    while (i < n && isNameChar(src.charCodeAt(i))) i += 1;
    if (i === start) return bad('malformed', 'An attribute name is not valid.');
    const name = src.slice(start, i);
    while (i < n && isSpace(src.charCodeAt(i))) i += 1;
    if (src[i] !== '=') return bad('malformed', 'An attribute has no value.');
    i += 1;
    while (i < n && isSpace(src.charCodeAt(i))) i += 1;
    const quote = src[i];
    if (quote !== '"' && quote !== "'")
      return bad('malformed', 'An attribute value is not quoted.');
    const end = src.indexOf(quote, i + 1);
    if (end === -1)
      return bad('malformed', 'An attribute value is not closed.');
    if (found.size >= MAX_ATTRS)
      return bad('malformed', `A tag has more than ${MAX_ATTRS} attributes.`);
    if (found.has(name))
      return bad('malformed', `The attribute ${name} is repeated.`);
    const lower = name.toLowerCase();
    if (!LONG_VALUE.has(lower) && end - i - 1 > MAX_VALUE)
      return bad(
        'malformed',
        `The attribute ${name} is longer than ${MAX_VALUE} characters.`,
      );
    if (KNOWN_ATTRS.has(lower) && lower !== name)
      return bad('malformed', `The attribute ${name} must be lower case.`);
    found.set(name, decode(src.slice(i + 1, valueEnd(lower, i + 1, end))));
    i = end + 1;
    if (i < n && !isSpace(src.charCodeAt(i)))
      return bad('malformed', 'Attributes must be separated by white space.');
  }
}

export type Tag = {
  end: number;
  closing: boolean;
  name: string;
  attrs: string;
  selfClose: boolean;
};

/**
 * Finds the end of the tag that starts at `start` and splits it into name and attribute text.
 *
 * @remarks The part of a tag outside quotes is limited to 8 KB; the quoted values are not limited here (the
 * report is capped at 512 KB as a whole). Each step either advances or fails, and a quote is matched with one
 * `indexOf` that consumes it, so the walk is linear and a missing `>` or quote stops the scan.
 */
export function readTag(xml: string, start: number): Tag {
  let i = start + 1;
  let budget = MAX_TAG;
  for (; i < xml.length; i += 1) {
    const ch = xml[i];
    if (ch === '"' || ch === "'") {
      const close = xml.indexOf(ch, i + 1);
      if (close === -1)
        return bad('malformed', 'An attribute value is not closed.');
      i = close;
    } else if (ch === '>') break;
    else if ((budget -= 1) < 0)
      return bad(
        'malformed',
        'A tag is longer than 8 KB outside its attribute values.',
      );
  }
  if (i >= xml.length) return bad('malformed', 'A tag is not closed.');
  let inner = xml.slice(start + 1, i);
  const selfClose = inner.endsWith('/');
  if (selfClose) inner = inner.slice(0, -1);
  const closing = inner[0] === '/';
  const from = closing ? 1 : 0;
  let j = from;
  while (j < inner.length && isNameChar(inner.charCodeAt(j))) j += 1;
  if (j === from) return bad('malformed', 'A tag has no name.');
  const full = inner.slice(from, j);
  const local = full.slice(full.lastIndexOf(':') + 1).toLowerCase();
  if (j < inner.length && !isSpace(inner.charCodeAt(j)))
    return bad('malformed', 'A tag name is followed by an invalid character.');
  return { end: i + 1, closing, name: local, attrs: inner.slice(j), selfClose };
}

/** A count attribute: 1 to 9 ASCII digits, nothing else (no sign, space, decimal point or exponent). */
export function toCount(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value.length < 1 || value.length > 9)
    return bad('malformed', 'A count attribute is not a plain integer.');
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x30 || code > 0x39)
      return bad('malformed', 'A count attribute is not a plain integer.');
  }
  return Number(value);
}
