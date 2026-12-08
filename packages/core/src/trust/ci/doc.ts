import { relative, join } from 'node:path';
import type { OwnerKey } from '../owner-key.js';
import type { TrustStoreDoc } from '../schema.js';
import type { ExportPlan } from './plan.js';

/**
 * The `trust.json` of a bundle (ADR 0025 Amendment 2026-11-02 section 1, "Fields of the exported trust.json that
 * differ from the source"): marked `ci`, with the `anchor`, `exportSeq`, `latestRevision` and `sessionDir` removed, each
 * project root and flows root rewritten to its runner path and signed again, roots of other purposes dropped, and the
 * signed `ci` section added. Every other entry is copied with its owner signature.
 *
 * @remarks `head` is left for the writer. The caller has verified every source entry (`planExport`).
 */
export function buildCiDoc(
  d: TrustStoreDoc,
  key: OwnerKey,
  plan: ExportPlan,
): TrustStoreDoc {
  const projects = Object.fromEntries(
    Object.entries(d.projects).map(([name, p]) => {
      const { sig: _sig, ...rest } = p;
      const value = { ...rest, root: plan.runnerRoots[name] ?? rest.root };
      return [
        name,
        { ...value, sig: key.signEntry({ id: name, kind: 'projects', value }) },
      ];
    }),
  );
  const roots = d.roots.flatMap((r) => {
    if (r.purpose !== 'flows') return [];
    const name = Object.keys(plan.sources).find((n) => {
      const s = plan.sources[n] ?? '';
      return r.path === s || r.path.startsWith(`${s}/`);
    });
    if (name === undefined) return [];
    const { sig: _sig, ...rest } = r;
    const value = {
      ...rest,
      path: join(
        plan.runnerRoots[name] ?? '',
        relative(plan.sources[name] ?? '', r.path),
      ),
    };
    return [
      {
        ...value,
        sig: key.signEntry({ id: value.path, kind: 'roots', value }),
      },
    ];
  });
  const ci = {
    layout: plan.layout,
    bundleId: plan.bundleId,
    bundleSeq: plan.bundleSeq,
    ownerFingerprint: key.fingerprint,
    expires: plan.expires,
  };
  const { anchor: _a, exportSeq: _e, sessionDir: _s, head: _h, ...rest } = d;
  return {
    ...rest,
    markers: ['ci'],
    projects,
    roots,
    latestRevision: {},
    ci: { ...ci, sig: key.signEntry({ id: 'ci', kind: 'ci', value: ci }) },
  };
}
