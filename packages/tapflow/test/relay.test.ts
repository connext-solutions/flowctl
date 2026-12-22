import { describe, expect, it } from 'vitest';
import {
  redact,
  relayAddress,
  TapflowRunError,
  TapflowUploadError,
} from '../src/index.js';

describe('relayAddress', () => {
  it('maps ws to http and wss to https and drops the root path', () => {
    expect(relayAddress('ws://relay.lan:8080/', 'run')).toEqual({
      http: 'http://relay.lan:8080',
      ws: 'ws://relay.lan:8080',
    });
    expect(relayAddress('wss://r.example.com', 'upload')).toEqual({
      http: 'https://r.example.com',
      ws: 'wss://r.example.com',
    });
    expect(relayAddress('https://r.example.com', 'run').ws).toBe(
      'wss://r.example.com',
    );
  });

  it.each([
    'ws://u:p@host',
    'ws://user@host',
    'ftp://host',
    'nope',
    'ws://host?token=x',
    'ws://host#x',
    'ws://host/base',
    'ws://host\\evil',
    'ws://ho st',
    'ws://host\n',
  ])('refuses %s', (url) => {
    expect(() => relayAddress(url, 'run')).toThrow(TapflowRunError);
    expect(() => relayAddress(url, 'upload')).toThrow(TapflowUploadError);
  });

  it('does not echo the URL in the error', () => {
    expect(() => relayAddress('ws://u:secret@host', 'run')).toThrow(
      /^(?!.*secret)/,
    );
  });
});

describe('redact', () => {
  it('masks every occurrence', () => {
    expect(redact('a tflw_pat_x b tflw_pat_x', 'tflw_pat_x')).toBe(
      'a *** b ***',
    );
    expect(() => redact('keep', '')).toThrow(TapflowRunError);
  });
});

describe('redact forms', () => {
  const secret = 'tflw_pat_a/b+c=';
  it('masks raw, URL-encoded, JSON-escaped and base64 spellings', () => {
    const base64 = Buffer.from(secret).toString('base64');
    const text = [
      secret,
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1),
      base64,
    ].join(' | ');
    const out = redact(text, secret);
    expect(out).not.toContain('tflw_pat');
    expect(out).not.toContain(base64);
  });
});
