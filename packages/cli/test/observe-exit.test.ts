import { describe, expect, it } from 'vitest';
import { observeExit } from '../src/observe-cmd.js';

/** ADR 0050: `--require-complete` makes a pass on a truncated map exit 2; a real finding still exits 1. */
describe('observeExit', () => {
  const at = (over: Partial<Parameters<typeof observeExit>[0]>) => ({
    error: false,
    failed: false,
    truncated: false,
    ...over,
  });

  it('keeps today’s codes without the flag, a truncated pass included', () => {
    expect(observeExit(at({}), false)).toBe(0);
    expect(observeExit(at({ truncated: true }), false)).toBe(0);
    expect(observeExit(at({ failed: true }), false)).toBe(1);
    expect(observeExit(at({ error: true }), false)).toBe(2);
  });

  it('exits 2 for a pass on a truncated map with the flag, and changes nothing on a complete map', () => {
    expect(observeExit(at({ truncated: true }), true)).toBe(2);
    expect(observeExit(at({}), true)).toBe(0);
  });

  it('keeps 1 for a failed check on a truncated map: a finding is certain on the pages that were seen', () => {
    expect(observeExit(at({ failed: true, truncated: true }), true)).toBe(1);
  });

  it('keeps 2 for an error, flag or not', () => {
    expect(observeExit(at({ error: true, truncated: true }), true)).toBe(2);
  });
});
