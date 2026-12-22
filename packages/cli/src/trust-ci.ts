import {
  type BundleReport,
  defaultKeyDir,
  displayText,
  exportForCi,
  type ExportPlan,
  installBundle,
  loadOwnerKey,
  type OwnerKey,
  planExport,
  TrustError,
  type TrustStore,
  verifyBundle,
  type VerifyOptions,
} from '@flowctl/core';
import type { Values } from './argv.js';
import { confirmNonce, openTty, type Tty } from './trust-tty.js';

/**
 * The phrase the owner types to export a `signed` bundle (ADR 0025 Amendment 2026-11-02 section 2, owner decision
 * (a)): the layout protects delivery of the bundle and nothing that runs on the runner.
 */
export const SIGNED_PHRASE = 'signed bundles protect delivery only';

/** The screen of `trust export --for-ci`: what is exported, what `signed` protects and what it does not. */
export function exportScreen(plan: ExportPlan): string[] {
  const roots = Object.entries(plan.runnerRoots).map(
    ([name, path]) =>
      `  project ${displayText(name)}: ${displayText(plan.sources[name] ?? '')} -> ${displayText(path)}`,
  );
  const c = plan.counts;
  return [
    '',
    `export for a CI runner: bundle ${plan.bundleSeq} (${plan.bundleId}) into ${displayText(plan.dir)}`,
    `layout signed, expires ${plan.expires} (${plan.days} days)`,
    ...roots,
    `copied with their owner signatures: ${c.envs} envs, ${c.profiles} profiles, ${c.hooks} hook consents, ${c.productionOrigins} production origins, ${c.reviewerKeys} reviewer keys, ${c.system1} system1, ${c.tapflow} tapflow`,
    'The bundle holds no secret, but trust.log and every entry above are readable by whoever gets the bundle.',
    '',
    'The signed layout PROTECTS: delivery integrity (an altered, swapped, expired or other-owner bundle is refused),',
    'every signed entry against your public key, and a pull request that changes only repository files.',
    'It does NOT protect against: code running as the job user (it can replace the whole store with its own),',
    'a pull request that edits the workflow, sudo on the runner, or a flowctl binary built from the checked-out tree.',
    'Run flowctl from a trusted ref, pass --ci-pin on every run from a variable a pull request cannot edit, and',
    'run pull-request code in another job.',
    '',
  ];
}

/**
 * Shows {@link exportScreen}, asks for the typed phrase and a nonce, unlocks the owner key and writes the bundle.
 *
 * @param unlock turns the typed passphrase into the owner key.
 * @throws {TrustError} `confirmation_mismatch` for a wrong phrase or nonce; `key_unlock_failed`; whatever
 *   {@link exportForCi} refuses.
 */
export function confirmAndExport(
  tty: Tty,
  store: TrustStore,
  plan: ExportPlan,
  unlock: (passphrase: string) => OwnerKey,
): BundleReport {
  tty.write(exportScreen(plan).join('\n'));
  const typed = tty.ask(`To accept this, type: ${SIGNED_PHRASE}\n> `);
  if (typed.trim() !== SIGNED_PHRASE)
    throw new TrustError(
      'confirmation_mismatch',
      'The phrase did not match; nothing was exported.',
    );
  confirmNonce(tty, `export bundle ${plan.bundleSeq} for CI`);
  const key = unlock(tty.ask('Owner-key passphrase: ', { echo: false }));
  return exportForCi(store, key, plan);
}

/** The `key=value` lines a bundle report prints, in the order of the ADR. */
export function reportLines(r: BundleReport): string[] {
  return [
    `bundleId=${r.bundleId}`,
    `bundleSeq=${r.bundleSeq}`,
    `layout=${r.layout}`,
    `expires=${r.expires}`,
    `ownerFingerprint=${r.ownerFingerprint}`,
    `trustLogHead=${r.trustLogHead}`,
    ...Object.entries(r.files).map(([k, v]) => `files.${k}=${v}`),
    `runnerRoots=${JSON.stringify(r.runnerRoots)}`,
  ];
}

/**
 * `flowctl trust export --for-ci <dir> --layout signed --runner-root <source>=<runner>... [--expires <days>]`.
 * Every refusal that needs no terminal comes first (usage errors, exit 2); then `/dev/tty`.
 *
 * @throws {TrustError} see {@link planExport} and {@link confirmAndExport}; `tty_required` without a terminal.
 */
export function trustExport(
  store: TrustStore,
  args: string[],
  v: Values,
  out: (s: string) => void,
): void {
  if (v['for-ci'] !== true)
    throw new TrustError(
      'trust_entry_invalid',
      'trust export needs --for-ci <dir>; it is the only export there is.',
    );
  const plan = planExport(store, {
    dir: args[0] ?? '',
    layout: v.layout,
    runnerRoots: v['runner-root'] ?? [],
    expires: v.expires,
  });
  const tty = openTty();
  try {
    const report = confirmAndExport(tty, store, plan, (pass) =>
      loadOwnerKey(defaultKeyDir(), pass),
    );
    out(`${reportLines(report).join('\n')}\n`);
  } finally {
    tty.close();
  }
}

/**
 * `flowctl trust verify-bundle <dir> --owner-fingerprint <hex> --expect-layout signed [--min-seq <n>] [--install]`:
 * unguarded and non-interactive; writes only with `--install`, which copies the verified bundle to `store`.
 *
 * @param store the directory `--install` creates; the owner's default store directory on a runner.
 * @throws {TrustError} `ci_pin_invalid` for a missing or malformed option; the refusals of
 *   {@link verifyBundle} and `installBundle`.
 */
export function trustVerifyBundle(
  args: string[],
  v: Values,
  store: string,
  out: (s: string) => void,
): void {
  const fingerprint = v['owner-fingerprint'] ?? '';
  const layout = v['expect-layout'];
  const min = v['min-seq'];
  if (
    !/^[0-9a-f]{64}$/.test(fingerprint) ||
    (layout !== 'uid' && layout !== 'signed') ||
    (min !== undefined && !/^[0-9]+$/.test(min))
  )
    throw new TrustError(
      'ci_pin_invalid',
      'verify-bundle needs --owner-fingerprint <64 lowercase hex> and --expect-layout uid|signed; --min-seq is a whole number.',
    );
  const o: VerifyOptions = {
    ownerFingerprint: fingerprint,
    layout,
    ...(min === undefined ? {} : { minSeq: Number(min) }),
  };
  const dir = args[0] ?? '';
  const report =
    v.install === true ? installBundle(dir, store, o) : verifyBundle(dir, o);
  out(`${reportLines(report).join('\n')}\n`);
}
