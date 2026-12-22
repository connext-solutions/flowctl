import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addTapflow,
  planTapflow,
  exportForCi,
  planExport,
  TrustStore,
  verifyBundle,
} from '../src/trust/index.js';
import { kindOf } from './rotate-fixture.js';
import {
  ciSource,
  exportSigned,
  pin,
  signedRequest,
} from './trust-ci-fixture.js';
import { editStore, testOwnerKey } from './trust-fixture.js';

const json = (path: string): Record<string, any> =>
  JSON.parse(readFileSync(path, 'utf8'));

describe('trust export --for-ci (ADR 0025 Amendment 2026-11-02 section 1)', () => {
  it('copies the tapflow grants into a bundle that verifies, and counts them', () => {
    const s = ciSource();
    const add = {
      env: 'local',
      relay: 'http://127.0.0.1:4000',
      tokenEnv: 'TAPFLOW_TOKEN',
    };
    addTapflow(s.store, testOwnerKey(), add, planTapflow(s.store, add).after);
    const store = TrustStore.open(s.store.dir);
    expect(
      planExport(store, signedRequest(s.root, s.bundle)).counts.tapflow,
    ).toBe(1);
    const report = exportSigned(store, signedRequest(s.root, s.bundle));
    expect(verifyBundle(s.bundle, pin()).bundleId).toBe(report.bundleId);
    expect(json(join(s.bundle, 'store', 'trust.json')).tapflow.grants).toEqual([
      {
        envName: 'local',
        origin: 'http://127.0.0.1:4000',
        tokenEnv: 'TAPFLOW_TOKEN',
      },
    ]);
  });

  it('writes a signed bundle that verifies and records the export in the source', () => {
    const s = ciSource();
    const report = exportSigned(s.store, signedRequest(s.root, s.bundle));
    expect(report).toMatchObject({ layout: 'signed', bundleSeq: 1 });
    expect(report.ownerFingerprint).toBe(testOwnerKey().fingerprint);
    expect(readdirSync(s.bundle).sort()).toEqual([
      'bundle.json',
      'bundle.sig',
      'store',
    ]);
    expect(readdirSync(join(s.bundle, 'store')).sort()).toEqual([
      'ledgers',
      'trust.json',
      'trust.log',
    ]);
    expect(verifyBundle(s.bundle, pin()).bundleId).toBe(report.bundleId);
    const source = TrustStore.open(s.store.dir);
    expect(source.data.exportSeq?.value).toBe(1);
    expect(source.log.at(-1)?.kind).toBe('export');
    expect(source.isCi).toBe(false);
  });

  it('numbers the next export one higher', () => {
    const s = ciSource();
    exportSigned(s.store, signedRequest(s.root, s.bundle));
    const again = join(dirname(s.bundle), 'second');
    const report = exportSigned(
      TrustStore.open(s.store.dir),
      signedRequest(s.root, again),
    );
    expect(report.bundleSeq).toBe(2);
    expect(TrustStore.open(s.store.dir).data.exportSeq?.value).toBe(2);
  });

  it('marks the copy ci and removes what a runner must not hold', () => {
    const s = ciSource();
    exportSigned(s.store, signedRequest(s.root, s.bundle, { expires: '7' }));
    const doc = json(join(s.bundle, 'store', 'trust.json'));
    expect(doc.markers).toEqual(['ci']);
    expect(doc.ci).toMatchObject({ layout: 'signed' });
    for (const gone of ['anchor', 'exportSeq', 'sessionDir'])
      expect(doc[gone]).toBeUndefined();
    expect(doc.latestRevision).toEqual({});
    expect(Object.keys(doc.projects)).toEqual(['test-project']);
  });

  it('rewrites the project and flows roots to the runner path and signs them again', () => {
    const s = ciSource();
    const runner = join(dirname(s.root), 'runner-checkout');
    mkdirSync(s.c.flowsPath, { recursive: true });
    exportSigned(s.store, {
      dir: s.bundle,
      layout: 'signed',
      runnerRoots: [`${s.root}=${runner}`],
    });
    const doc = json(join(s.bundle, 'store', 'trust.json'));
    expect(doc.projects['test-project'].root).toBe(runner);
    const flows = doc.roots.map((r: { path: string }) => r.path);
    expect(flows.every((p: string) => p.startsWith(`${runner}/`))).toBe(true);
    expect(verifyBundle(s.bundle, pin()).runnerRoots).toEqual({
      'test-project': runner,
    });
  });

  it('refuses a layout that is missing, unknown or not built yet', () => {
    const s = ciSource();
    for (const layout of [undefined, 'both', 'uid'])
      expect(
        kindOf(() =>
          planExport(s.store, signedRequest(s.root, s.bundle, { layout })),
        ),
      ).toBe('layout_invalid:');
  });

  it('refuses --expires outside a whole 1 to 90', () => {
    const s = ciSource();
    for (const expires of ['0', '91', '1.5', 'x', '-3'])
      expect(
        kindOf(() =>
          planExport(s.store, signedRequest(s.root, s.bundle, { expires })),
        ),
      ).toBe('expires_invalid:');
  });

  it('refuses a directory that is not empty, and one inside the store', () => {
    const s = ciSource();
    mkdirSync(s.bundle);
    writeFileSync(join(s.bundle, 'old'), 'x');
    expect(
      kindOf(() => planExport(s.store, signedRequest(s.root, s.bundle))),
    ).toBe('bundle_dir_not_empty:');
    expect(
      kindOf(() =>
        planExport(s.store, signedRequest(s.root, join(s.store.dir, 'bundle'))),
      ),
    ).toBe('trust_entry_invalid:');
  });

  it.each([
    ['a relative path', 'checkout'],
    ['a dot-dot component', '/runner/../etc'],
    ['a trailing slash', '/runner/work/'],
    ['a glob', '/runner/*'],
    ['a variable', '/runner/$HOME'],
    ['a tilde', '~/work'],
    ['a credential directory', '/runner/.ssh/work'],
    ['the root', '/'],
  ])('refuses a runner path with %s', (_, path) => {
    const s = ciSource();
    expect(
      kindOf(() =>
        planExport(s.store, {
          dir: s.bundle,
          layout: 'signed',
          runnerRoots: [`${s.root}=${path}`],
        }),
      ),
    ).toBe('runner_root_invalid:');
  });

  it('refuses a runner path that holds the passwd home of this machine', () => {
    const s = ciSource();
    expect(
      kindOf(() =>
        planExport(s.store, {
          dir: s.bundle,
          layout: 'signed',
          runnerRoots: [`${s.root}=${dirname(userInfo().homedir)}`],
        }),
      ),
    ).toBe('runner_root_invalid:');
  });

  it('refuses a mapping for an unknown project, a missing one and a repeated one', () => {
    const s = ciSource();
    const bad = (runnerRoots: string[]) =>
      kindOf(() =>
        planExport(s.store, { dir: s.bundle, layout: 'signed', runnerRoots }),
      );
    expect(bad([])).toBe('runner_root_invalid:');
    expect(bad(['/nowhere=/runner/a'])).toBe('runner_root_invalid:');
    expect(bad([`${s.root}=/runner/a`, `${s.root}=/runner/b`])).toBe(
      'runner_root_invalid:',
    );
    expect(bad([`${s.root}`])).toBe('runner_root_invalid:');
  });

  it('refuses a flows root outside every project root', () => {
    const s = ciSource();
    editStore(s.store.dir, (d) => ({
      ...d,
      roots: [
        ...d.roots,
        { purpose: 'flows', path: '/elsewhere/flows', sig: 'x' },
      ],
    }));
    expect(
      kindOf(() =>
        planExport(
          TrustStore.open(s.store.dir),
          signedRequest(s.root, s.bundle),
        ),
      ),
    ).toBe('export_root_outside_project:');
  });

  it('refuses a ci store, a section it cannot verify, and an entry that is not signed', () => {
    const s = ciSource();
    const plan = planExport(s.store, signedRequest(s.root, s.bundle));
    editStore(s.store.dir, (d) => ({ ...d, destructiveConfirm: [{}] }));
    expect(
      kindOf(() =>
        planExport(
          TrustStore.open(s.store.dir),
          signedRequest(s.root, s.bundle),
        ),
      ),
    ).toBe('trust_entry_invalid:');
    editStore(s.store.dir, (d) => ({
      ...d,
      destructiveConfirm: [],
      markers: ['ci'],
    }));
    expect(
      kindOf(() =>
        planExport(
          TrustStore.open(s.store.dir),
          signedRequest(s.root, s.bundle),
        ),
      ),
    ).toBe('trust_entry_invalid:');
    expect(plan.bundleSeq).toBe(1);
  });

  it('writes nothing for the wrong key, and nothing when the store changed since the plan', () => {
    const s = ciSource();
    const plan = planExport(s.store, signedRequest(s.root, s.bundle));
    editStore(s.store.dir, (d) => ({ ...d }));
    expect(kindOf(() => exportForCi(s.store, testOwnerKey(), plan))).toBe(
      'store_busy:',
    );
    expect(() => readdirSync(s.bundle)).toThrow();
  });
});
