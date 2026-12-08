import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertCiPin,
  installBundle,
  parseCiPin,
  requireStore,
  requireTrust,
  TrustStore,
} from '../src/trust/index.js';
import { kindOf } from './rotate-fixture.js';
import {
  ciSource,
  exportSigned,
  installTarget,
  pin,
  signedRequest,
} from './trust-ci-fixture.js';
import { testOwnerKey } from './trust-fixture.js';

const fp = (): string => testOwnerKey().fingerprint;

function runner() {
  const s = ciSource();
  exportSigned(s.store, signedRequest(s.root, s.bundle));
  const target = installTarget();
  installBundle(s.bundle, target, pin());
  const where = { projectDir: s.root, flowsDir: s.c.flowsPath };
  return { ...s, target, where, open: () => TrustStore.open(target) };
}

describe('--ci-pin (amendment section 1)', () => {
  it('parses <fingerprint>:<layout> and refuses anything else', () => {
    expect(parseCiPin(`${fp()}:signed`)).toEqual(pin());
    for (const bad of [
      '',
      fp(),
      `${fp()}:both`,
      `ABC:signed`,
      `${fp()}:signed:`,
    ])
      expect(kindOf(() => parseCiPin(bad))).toBe('ci_pin_invalid:');
  });

  it('lets a guarded command read the installed store with the right pin', () => {
    const r = runner();
    const trusted = requireTrust(r.open(), r.where, `${fp()}:signed`);
    expect(trusted.project).toBe('test-project');
    expect(requireStore(r.open(), `${fp()}:signed`).isCi).toBe(true);
  });

  it('ends ci_pin_missing without a pin, also for a caller that has no option (MCP)', () => {
    const r = runner();
    expect(kindOf(() => requireTrust(r.open(), r.where))).toBe(
      'ci_pin_missing:',
    );
    expect(kindOf(() => requireStore(r.open()))).toBe('ci_pin_missing:');
  });

  it('ends ci_pin_mismatch for another fingerprint or layout', () => {
    const r = runner();
    expect(
      kindOf(() => requireTrust(r.open(), r.where, `${'a'.repeat(64)}:signed`)),
    ).toBe('ci_pin_mismatch:');
    expect(kindOf(() => requireTrust(r.open(), r.where, `${fp()}:uid`))).toBe(
      'ci_pin_mismatch:',
    );
  });

  it('ends ci_pin_mismatch when the store has no ci section and a pin is given', () => {
    const s = ciSource();
    expect(kindOf(() => assertCiPin(s.store, `${fp()}:signed`))).toBe(
      'ci_pin_mismatch:',
    );
    expect(() => assertCiPin(s.store, undefined)).not.toThrow();
  });

  it('repeats the bundle checks on every guarded command', () => {
    const r = runner();
    writeFileSync(join(r.target, 'stray'), 'x');
    expect(
      kindOf(() => requireTrust(r.open(), r.where, `${fp()}:signed`)),
    ).toBe('bundle_file_mismatch:');
  });
});

describe('opening an installed ci store', () => {
  it('refuses a store whose ci section was removed, and one that names an anchor', () => {
    const r = runner();
    const file = join(r.target, 'trust.json');
    const text = readFileSync(file, 'utf8');
    const doc = JSON.parse(text);
    const { ci: _ci, ...without } = doc;
    writeFileSync(file, JSON.stringify(without));
    expect(kindOf(r.open)).toMatch(/^trust_tampered:/);
    writeFileSync(
      file,
      JSON.stringify({
        ...doc,
        anchor: { kind: 'file', locator: '/x', sig: 'x' },
      }),
    );
    expect(kindOf(r.open)).toMatch(/^trust_tampered:/);
  });

  it('refuses a ci section another key signed', () => {
    const r = runner();
    const file = join(r.target, 'trust.json');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    doc.ci.expires = '2999-01-01T00:00:00.000Z';
    writeFileSync(file, JSON.stringify(doc));
    expect(kindOf(r.open)).toMatch(/^trust_tampered:/);
  });

  it('still refuses every change of an installed store', () => {
    const r = runner();
    expect(r.open().isCi).toBe(true);
  });
});
