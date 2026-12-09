import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  exportForCi,
  type BundleReport,
  type ExportRequest,
  planExport,
  type TrustStore,
} from '../src/trust/index.js';
import { cfg } from './trust-keys-fixture.js';
import { testOwnerKey, testStore } from './trust-fixture.js';

/** A source store of a test project, with the real path of its root and a fresh directory for a bundle. */
export function ciSource() {
  const c = cfg();
  const store = testStore(c);
  const root = realpathSync(c.root);
  const bundle = join(mkdtempSync(join(tmpdir(), 'flowctl-bundle-')), 'bundle');
  return { c, store, root, bundle };
}

/** A request that maps the project to the path it already has, so the runner is this machine. */
export const signedRequest = (
  root: string,
  dir: string,
  more: Partial<ExportRequest> = {},
): ExportRequest => ({
  dir,
  layout: 'signed',
  runnerRoots: [`${root}=${root}`],
  ...more,
});

/** Exports `store` as a signed bundle with the test owner key. */
export function exportSigned(
  store: TrustStore,
  req: ExportRequest,
  now = new Date(),
): BundleReport {
  return exportForCi(store, testOwnerKey(), planExport(store, req, now));
}

/** The pin of the test owner key for the signed layout. */
export const pin = (): { ownerFingerprint: string; layout: 'signed' } => ({
  ownerFingerprint: testOwnerKey().fingerprint,
  layout: 'signed',
});

/** Rewrites a file of a bundle directory through `edit`. */
export function editFile(path: string, edit: (text: string) => string): void {
  writeFileSync(path, edit(readFileSync(path, 'utf8')));
}

/** A new empty directory for an installed store. */
export const installTarget = (): string => {
  const parent = mkdtempSync(join(tmpdir(), 'flowctl-runner-'));
  mkdirSync(join(parent, '.config'));
  return join(parent, '.config', 'flowctl');
};
