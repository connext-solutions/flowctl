import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  installBundle,
  TrustStore,
  verifyBundle,
  verifyInstalled,
} from '../src/trust/index.js';
import { canonicalJson } from '../src/trust/canonical.js';
import { createOwnerKey, type VerifyOptions } from '../src/trust/index.js';
import { kindOf } from './rotate-fixture.js';
import {
  ciSource,
  editFile,
  exportSigned,
  installTarget,
  pin,
  signedRequest,
} from './trust-ci-fixture.js';
import { testOwnerKey } from './trust-fixture.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const sha = (b: Buffer | string): string =>
  createHash('sha256').update(b).digest('hex');

function bundle(more = {}) {
  const s = ciSource();
  exportSigned(s.store, signedRequest(s.root, s.bundle, more));
  return {
    ...s,
    kind: (o: VerifyOptions = pin()) => kindOf(() => verifyBundle(s.bundle, o)),
  };
}

/** Rewrites `trust.json` of a bundle and brings the manifest back in line, signed by `key`. */
function resign(dir: string, edit: (doc: Record<string, any>) => void): void {
  const file = join(dir, 'store', 'trust.json');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  edit(doc);
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  const manifest = JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8'));
  manifest.files['store/trust.json'] = sha(readFileSync(file));
  const text = canonicalJson(manifest);
  writeFileSync(join(dir, 'bundle.json'), text);
  writeFileSync(
    join(dir, 'bundle.sig'),
    testOwnerKey().signBundle(Buffer.from(text)),
  );
}

describe('trust verify-bundle (amendment section 1, one test per check)', () => {
  it('passes a fresh bundle and reports the manifest', () => {
    const b = bundle();
    const r = verifyBundle(b.bundle, pin());
    expect(r.layout).toBe('signed');
    expect(Object.keys(r.files).sort()).toEqual([
      'store/trust.json',
      'store/trust.log',
    ]);
    expect(r.trustLogHead).toMatch(/^[0-9a-f]{64}$/);
  });

  it('1: a missing signature is bundle_unsigned', () => {
    const b = bundle();
    rmSync(join(b.bundle, 'bundle.sig'));
    expect(b.kind()).toBe('bundle_unsigned:');
  });

  it('1: a symlinked manifest is bundle_unsigned', () => {
    const b = bundle();
    const real = join(b.bundle, 'real.json');
    writeFileSync(real, readFileSync(join(b.bundle, 'bundle.json')));
    rmSync(join(b.bundle, 'bundle.json'));
    symlinkSync(real, join(b.bundle, 'bundle.json'));
    expect(b.kind()).toBe('bundle_unsigned:');
  });

  it('2: another fingerprint or layout than the pinned one', () => {
    const b = bundle();
    expect(b.kind({ ownerFingerprint: 'a'.repeat(64), layout: 'signed' })).toBe(
      'bundle_fingerprint_mismatch:',
    );
    expect(
      b.kind({ ownerFingerprint: pin().ownerFingerprint, layout: 'uid' }),
    ).toBe('bundle_layout_mismatch:');
  });

  it('3: a changed byte of the manifest is bundle_signature_invalid', () => {
    const b = bundle();
    const file = join(b.bundle, 'bundle.json');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/"createdAt":"(\d)/, '"createdAt":"1'));
    expect(b.kind()).toBe('bundle_signature_invalid:');
  });

  it('4: a changed byte, a stray file and a symlink are bundle_file_mismatch', () => {
    const edited = bundle();
    editFile(join(edited.bundle, 'store', 'trust.json'), (t) => `${t} `);
    expect(edited.kind()).toBe('bundle_file_mismatch:');
    const stray = bundle();
    writeFileSync(join(stray.bundle, 'store', 'extra'), 'x');
    expect(stray.kind()).toBe('bundle_file_mismatch:');
    const linked = bundle();
    const file = join(linked.bundle, 'store', 'trust.log');
    const copy = join(linked.bundle, 'trust.log.copy');
    writeFileSync(copy, readFileSync(file));
    rmSync(file);
    symlinkSync(copy, file);
    expect(linked.kind()).toBe('bundle_file_mismatch:');
  });

  it('4: a file in ledgers/ is ledgers_invalid (not_empty)', () => {
    const b = bundle();
    writeFileSync(join(b.bundle, 'store', 'ledgers', 'r.jsonl'), '');
    expect(b.kind()).toBe('ledgers_invalid:not_empty');
  });

  it('5: an expired bundle, and a sequence below --min-seq', () => {
    const b = bundle({ expires: '1' });
    const later = new Date(Date.now() + 3 * 86_400_000);
    expect(kindOf(() => verifyBundle(b.bundle, { ...pin(), now: later }))).toBe(
      'bundle_expired:',
    );
    expect(kindOf(() => verifyBundle(b.bundle, { ...pin(), minSeq: 2 }))).toBe(
      'bundle_seq_below_min:',
    );
    expect(verifyBundle(b.bundle, { ...pin(), minSeq: 1 }).bundleSeq).toBe(1);
  });

  it('6: an entry changed and the files and manifest signed again is trust_tampered', () => {
    const b = bundle();
    resign(b.bundle, (d) => {
      d.projects['test-project'].defaultEnv = 'other';
    });
    expect(b.kind()).toBe('trust_tampered:bad_signature');
  });

  it('a bundle another key signed end to end is bundle_fingerprint_mismatch', () => {
    const b = bundle();
    const other = createOwnerKey(
      join(mkdtempSync(join(tmpdir(), 'flowctl-other-')), 'keys'),
      'another long passphrase here',
    );
    const manifest = JSON.parse(
      readFileSync(join(b.bundle, 'bundle.json'), 'utf8'),
    );
    manifest.ownerPublicKey = other.publicKey.toString('base64');
    manifest.ownerFingerprint = other.fingerprint;
    const text = canonicalJson(manifest);
    writeFileSync(join(b.bundle, 'bundle.json'), text);
    writeFileSync(
      join(b.bundle, 'bundle.sig'),
      other.signBundle(Buffer.from(text)),
    );
    expect(b.kind()).toBe('bundle_fingerprint_mismatch:');
  });
});

describe('verify-bundle --install and the per-run check', () => {
  it('installs a private store a guarded read accepts, and never overwrites it', () => {
    const b = bundle();
    const target = installTarget();
    installBundle(b.bundle, target, pin());
    expect(statSync(target).mode & 0o777).toBe(0o700);
    expect(statSync(join(target, 'trust.json')).mode & 0o777).toBe(0o600);
    expect(statSync(join(target, 'ledgers')).mode & 0o777).toBe(0o700);
    const store = TrustStore.open(target);
    expect(store.isCi).toBe(true);
    expect(verifyInstalled(target, pin()).bundleSeq).toBe(1);
    expect(kindOf(() => installBundle(b.bundle, target, pin()))).toBe(
      'store_exists:',
    );
  });

  it('refuses to install a bundle that does not verify, and writes nothing', () => {
    const b = bundle();
    const target = installTarget();
    rmSync(join(b.bundle, 'bundle.sig'));
    expect(kindOf(() => installBundle(b.bundle, target, pin()))).toBe(
      'bundle_unsigned:',
    );
    expect(() => statSync(target)).toThrow();
  });

  it('passes a second run after the first wrote a ledger, and fails an edited store', () => {
    const b = bundle();
    const target = installTarget();
    installBundle(b.bundle, target, pin());
    writeFileSync(join(target, 'ledgers', 'r_1.jsonl'), '{}\n');
    expect(verifyInstalled(target, pin()).bundleSeq).toBe(1);
    chmodSync(join(target, 'ledgers'), 0o755);
    expect(kindOf(() => verifyInstalled(target, pin()))).toBe(
      'ledgers_invalid:mode',
    );
    chmodSync(join(target, 'ledgers'), 0o700);
    rmSync(join(target, 'ledgers'), { recursive: true });
    mkdirSync(join(target, 'ledgers'), { mode: 0o700 });
    chmodSync(join(target, 'trust.json'), 0o600);
    editFile(join(target, 'trust.json'), (t) => `${t} `);
    expect(kindOf(() => verifyInstalled(target, pin()))).toBe(
      'bundle_file_mismatch:',
    );
  });
});
