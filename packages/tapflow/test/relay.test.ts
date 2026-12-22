import { describe, expect, it } from 'vitest';
import {
  redact,
  relayAddress,
  TapflowRunError,
  TapflowUploadError,
} from '../src/index.js';

describe('relayAddress', () => {
  it('maps ws to http and wss to https and keeps the path', () => {
    expect(relayAddress('ws://relay.lan:8080/', 'run')).toEqual({
      http: 'http://relay.lan:8080',
      ws: 'ws://relay.lan:8080',
    });
    expect(relayAddress('wss://r.example.com/base/', 'upload')).toEqual({
      http: 'https://r.example.com/base',
      ws: 'wss://r.example.com/base',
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
    expect(redact('keep', '')).toBe('keep');
  });
});
