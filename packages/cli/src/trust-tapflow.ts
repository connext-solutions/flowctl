import {
  addTapflow,
  defaultKeyDir,
  displayText,
  loadOwnerKey,
  planTapflow,
  planTapflowRevoke,
  revokeTapflow,
  type TrustedTapflow,
  requireStore,
  type TrustStore,
} from '@flowctl/core';
import { openFor } from './open-store.js';
import { confirmNonce, openTty } from './trust-tty.js';

const show = (s: TrustedTapflow | undefined): string =>
  s === undefined || s.grants.length === 0
    ? '  (none: Tapflow is off everywhere)\n'
    : s.grants
        .map(
          (g) =>
            `  env ${g.envName}: relay ${g.origin}, token variable ${g.tokenEnv}\n`,
        )
        .join('');

const isIn = (
  s: TrustedTapflow | undefined,
  g: TrustedTapflow['grants'][number],
): boolean =>
  s?.grants.some((x) => JSON.stringify(x) === JSON.stringify(g)) === true;

/**
 * The text the owner confirms: the grants before and after, the token variable.
 */
export function tapflowScreen(
  before: TrustedTapflow | undefined,
  after: TrustedTapflow,
  added: { origin: string; tokenEnv: string; envName: string },
): string {
  return displayText(
    `\nTapflow on this machine, now:\n${show(before)}after:\n${show(after)}NEW GRANT: env ${added.envName}, relay ${added.origin}, token variable ${added.tokenEnv}\nTapflow uploads your build and sends the value of ${added.tokenEnv} to ${added.origin}; allow only a relay you run, and a variable that holds only its token.\n`,
  );
}

/**
 * `flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`: opens the terminal first (a caller without one learns
 * nothing), shows the store's `tapflow` grants before and after, asks for the nonce, and signs the new section with the
 * owner key (ADR 0051). From then on a repo `tapflow` block outside the grants turns Tapflow off.
 *
 * @throws {TrustError} `tty_required` first; `trust_entry_invalid` (not a relay, not a variable name, a System 1 or
 *   profile variable, an env not trusted or production, a production host, an env's origin, plain http off this
 *   network, nothing new), `confirmation_mismatch`, `key_unlock_failed`, `store_busy`; `trust_tampered` for a key that
 *   is not the pinned one or a store changed outside flowctl.
 */
export function trustAddTapflow(
  store: TrustStore,
  args: string[],
  out: (s: string) => void,
): void {
  const [env = '', relay = '', tokenEnv = ''] = args;
  const add = { env, relay, tokenEnv };
  const tty = openTty();
  try {
    const { before, after } = planTapflow(store, add);
    const added = after.grants.find(
      (g) => g.envName === env && g.tokenEnv === tokenEnv && !isIn(before, g),
    ) ?? { envName: env, origin: '(unknown)', tokenEnv };
    tty.write(tapflowScreen(before, after, added));
    confirmNonce(
      tty,
      `allow Tapflow at ${added.origin} with ${added.tokenEnv} in ${added.envName}`,
    );
    const key = loadOwnerKey(
      defaultKeyDir(),
      tty.ask('Owner-key passphrase: ', { echo: false }),
    );
    addTapflow(store, key, add, after);
    out(
      `allowed Tapflow in ${added.envName} at ${added.origin} with ${added.tokenEnv}\n`,
    );
  } finally {
    tty.close();
  }
}

/**
 * `flowctl trust revoke tapflow <env> <relay>`: opens the terminal first, shows the grants before and after, asks for
 * the nonce, and signs the smaller section with the owner key. A repo that still names the relay then has Tapflow off
 * in that env.
 *
 * @throws {TrustError} `tty_required` first; `trust_entry_invalid` (not a relay, no such grant, a ci store),
 *   `confirmation_mismatch`, `key_unlock_failed`, `store_busy`; `trust_tampered`.
 */
export function trustRevokeTapflow(
  store: TrustStore,
  args: string[],
  out: (s: string) => void,
): void {
  const [env = '', relay = ''] = args;
  const tty = openTty();
  try {
    const { before, after } = planTapflowRevoke(store, { env, relay });
    tty.write(
      displayText(
        `\nTapflow on this machine, now:\n${show(before)}after:\n${show(after)}REVOKE: every grant of env ${env} at the relay you named.\n`,
      ),
    );
    confirmNonce(tty, `revoke Tapflow in ${env}`);
    const key = loadOwnerKey(
      defaultKeyDir(),
      tty.ask('Owner-key passphrase: ', { echo: false }),
    );
    revokeTapflow(store, key, { env, relay }, { before, after });
    out(`revoked Tapflow in ${displayText(env)}\n`);
  } finally {
    tty.close();
  }
}

/**
 * Runs `trust revoke tapflow` without reading `flowctl.config.yaml`: the command works on the store alone, so a broken
 * or missing repo config can never block a revocation.
 */
export function revokeTapflowNoConfig(
  args: string[],
  ciPin: string | undefined,
  deps: { openStore: () => TrustStore | undefined },
  out: (s: string) => void,
): number {
  const opened = openFor('trust revoke tapflow', deps);
  trustRevokeTapflow(
    requireStore(typeof opened === 'symbol' ? undefined : opened, ciPin),
    args,
    out,
  );
  return 0;
}
