import { describe, expect, it } from 'vitest';
import { cleanText, redact } from '../src/index.js';
import { Tail } from '../src/tail.js';

const TOKEN = 'tflw_pat_supersecret';

describe('cleanText', () => {
  it('removes ANSI, C0, DEL, C1, bidi, zero-width and separators', () => {
    const dirty = `a\u001b[31mb\u001b[0m\nc\rd\te\u007ff\u009bg\u202eh\u2066i\u200bj\u2028k\u2029l\ufeffm`;
    expect(cleanText(dirty)).toBe('abcdefghijklm');
  });

  it('keeps line feeds and tabs on request but still drops CR and ESC', () => {
    expect(cleanText('a\nb\tc\rd\u001b[1me', { keepLayout: true })).toBe(
      'a\nb\tcde',
    );
  });

  it('is linear on a hostile escape run', () => {
    const started = performance.now();
    cleanText('\u001b['.repeat(500_000));
    expect(performance.now() - started).toBeLessThan(300);
  });
});

describe('redact', () => {
  it('masks hex in both cases and truncated prefixes anywhere', () => {
    const hex = Buffer.from(TOKEN).toString('hex');
    const out = redact(`x ${hex} ${hex.toUpperCase()} y tflw_pat_sup z`, TOKEN);
    expect(out).toBe('x *** *** y *** z');
  });

  it('masks a token with control characters interleaved', () => {
    const woven = TOKEN.split('').join('\u001b[0m\u200b');
    expect(redact(woven, TOKEN)).toBe('***');
  });
});

describe('Tail', () => {
  it('takes a million one-byte chunks in under 2 seconds', () => {
    const tail = new Tail(TOKEN);
    const started = performance.now();
    for (let i = 0; i < 1_000_000; i += 1) tail.push(Buffer.from('x'));
    tail.push(Buffer.from(TOKEN));
    tail.end();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(tail.value().endsWith('***')).toBe(true);
  });

  it('masks a token that is cut by the window and one split across chunks', () => {
    const tail = new Tail(TOKEN);
    tail.push(Buffer.from('é'.repeat(70_000)));
    tail.push(Buffer.from(TOKEN.slice(0, 11)));
    tail.push(Buffer.from(TOKEN.slice(11)));
    tail.push(Buffer.from('€', 'utf8').subarray(0, 2));
    tail.push(Buffer.from('€', 'utf8').subarray(2));
    tail.end();
    const value = tail.value();
    expect(value).not.toContain('tflw_pat');
    expect(value).toContain('€');
  });

  it('keeps line feeds but never an injected workflow command start', () => {
    const tail = new Tail(TOKEN);
    tail.push('line one\n::error::forged\u001b[2K\r\n');
    tail.end();
    expect(tail.value()).toBe('line one\n\u2502 ::error::forged\n');
  });

  it('masks the part of a token in each stream that is at least 8 characters, not a shorter rest', () => {
    const out = new Tail(TOKEN);
    const err = new Tail(TOKEN);
    out.push(TOKEN.slice(0, 14));
    err.push(TOKEN.slice(14));
    out.end();
    err.end();
    expect(out.value()).toBe('***');
    expect(err.value()).toBe(TOKEN.slice(14));
  });
});
