import { describe, expect, it } from 'vitest';
import { cleanText, neutralizeTail, redact } from '../src/index.js';
import { Tail } from '../src/tail.js';

const TOKEN = 'tflw_pat_Zq3xK9mWv7LpR2dY';

describe('redact: raw first, then cleaned', () => {
  it('masks a token after an escape sequence that would swallow its head', () => {
    const text = `a\u001b[31 ${TOKEN}`;
    expect(cleanText(text)).toBe(`a${TOKEN.slice(1)}`);
    const out = redact(text, TOKEN);
    expect(out).not.toContain('Zq3x');
    expect(out).not.toContain('flw_pat');
  });

  it('masks the head of a token that the escape sequence would eat', () => {
    const token = '12345678abcdefg';
    const text = `x\u001b[${token}`;
    expect(cleanText(text)).toBe('xbcdefg');
    expect(redact(text, token)).not.toContain('bcdefg');
  });

  it('masks a token split by a newline, tab, space and combining marks', () => {
    const woven = `x ${TOKEN.slice(0, 10)}\n${TOKEN.slice(10, 14)}\t ${TOKEN.slice(14)}`;
    expect(redact(woven, TOKEN)).toBe('x ***');
    const marked = TOKEN.split('').join('\u0301');
    expect(redact(marked, TOKEN)).toBe('***');
  });

  it('masks the full-width, lower-case percent, entity and base64 spellings', () => {
    const secret = 'tflw_pat_a/b+c=Zq3xK9m';
    const fullwidth = [...secret]
      .map((c) => String.fromCodePoint(c.codePointAt(0)! + 0xfee0))
      .join('');
    const lower = encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (m) =>
      m.toLowerCase(),
    );
    const entities = [...secret]
      .map((c) => `&#x${c.codePointAt(0)!.toString(16)};`)
      .join('');
    const decimal = [...secret].map((c) => `&#${c.codePointAt(0)};`).join('');
    for (const spelled of [fullwidth, lower, entities, decimal]) {
      const out = redact(`<${spelled}>`, secret);
      expect(out).toBe('<***>');
    }
    for (const pad of ['', 'a', 'ab']) {
      const b64 = Buffer.from(pad + secret).toString('base64');
      const out = redact(`k=${b64}`, secret);
      expect(out).not.toContain(b64.slice(4, 20));
    }
  });

  it('masks every window of the token, not only the start, and extends over what matches', () => {
    expect(redact(`>> ${TOKEN.slice(7, 19)} <<`, TOKEN)).toBe('>> *** <<');
    expect(redact(`${TOKEN.slice(-9)}`, TOKEN)).toBe('***');
  });

  it('leaves a short unrelated piece alone', () => {
    expect(redact('pat_Zq3 text', TOKEN)).toBe('pat_Zq3 text');
  });

  it('stays linear on a million escape characters', () => {
    const started = performance.now();
    redact('\u001b'.repeat(1_000_000), TOKEN);
    redact('\u001b['.repeat(500_000), TOKEN);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('stays linear on a long repeated near match', () => {
    const started = performance.now();
    redact(TOKEN.slice(0, 7).repeat(40_000), TOKEN);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('redact ignores format characters', () => {
  it('masks a token with soft hyphens and word joiners inside', () => {
    const woven = TOKEN.split('').join('\u00ad\u2060');
    expect(redact(woven, TOKEN)).toBe('***');
  });
});

describe('neutralizeTail line breaks', () => {
  it.each(['\r', '\u2028', '\u2029', '\u0085'])(
    'treats %j as a line break',
    (sep) => {
      expect(neutralizeTail(`ok${sep}::error::x`)).toBe(
        'ok\n\u2502 ::error::x',
      );
    },
  );
  it.each(['travis_fold:start:x', 'travis_time:end:y'])('marks %s', (line) => {
    expect(neutralizeTail(line)).toBe(`\u2502 ${line}`);
  });
});

describe('Tail masks before cleaning and neutralises command lines', () => {
  it('masks a token behind an escape sequence in a tail', () => {
    const tail = new Tail(TOKEN);
    tail.push(`a\u001b[31 ${TOKEN}\n`);
    tail.end();
    expect(tail.value()).not.toContain('flw_pat');
    expect(tail.value().startsWith('a')).toBe(true);
  });

  it.each([
    ['::add-mask::x', '\u2502 ::add-mask::x'],
    ['::stop-commands::tok', '\u2502 ::stop-commands::tok'],
    ['##[error]x', '\u2502 ##[error]x'],
    ['  ::error::x', '\u2502   ::error::x'],
    ['--- fold', '\u2502 --- fold'],
    ['+++ open', '\u2502 +++ open'],
    ['~~~ x', '\u2502 ~~~ x'],
    ['^^^ +++', '\u2502 ^^^ +++'],
    ['a ::not at start', 'a ::not at start'],
  ])('neutralizeTail %j', (line, expected) => {
    expect(neutralizeTail(`ok\n${line}\nok`)).toBe(`ok\n${expected}\nok`);
  });

  it('applies to both tails of a run', () => {
    const tail = new Tail(TOKEN);
    tail.push('::add-mask::x\n##[error]y\n');
    tail.end();
    expect(tail.value()).toBe('\u2502 ::add-mask::x\n\u2502 ##[error]y\n');
  });
});
