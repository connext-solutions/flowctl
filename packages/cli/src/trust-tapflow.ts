import {
  addTapflow,
  defaultKeyDir,
  displayText,
  loadOwnerKey,
  planTapflow,
  type TrustedTapflow,
  type TrustStore,
} from '@flowctl/core';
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

/**
 * `flowctl trust add tapflow <env> <relay> <TOKEN_ENV>`: shows the store's `tapflow` section before and after, asks for
 * the nonce, and signs the new section with the owner key (ADR 0051). From then on a repo `tapflow.relayUrl`,
 * `tokenEnv` or `allowedEnvs` outside the section turns Tapflow off.
 *
 * @throws {TrustError} `trust_entry_invalid` (not a relay, not a variable name, a System 1 variable, an env not trusted
 *   or production, a production host, the env's own origin, plain http off this network, nothing new), `tty_required`,
 *   `confirmation_mismatch`, `key_unlock_failed`, `store_busy`; `trust_tampered` for a key that is not the pinned one
 *   or a store changed outside flowctl.
 */
export function trustAddTapflow(
  store: TrustStore,
  args: string[],
  out: (s: string) => void,
): void {
  const [env = '', relay = '', tokenEnv = ''] = args;
  const add = { env, relay, tokenEnv };
  const { before, after } = planTapflow(store, add);
  const tty = openTty();
  try {
    tty.write(
      displayText(
        `\nTapflow on this machine, now:\n${show(before)}after:\n${show(after)}TOKEN VARIABLE: ${tokenEnv}\nTapflow uploads your build and sends the value of ${tokenEnv} to ${relay}; allow only a relay you run, and a variable that holds only its token.\n`,
      ),
    );
    confirmNonce(tty, `allow Tapflow at ${relay} with ${tokenEnv} in ${env}`);
    const key = loadOwnerKey(
      defaultKeyDir(),
      tty.ask('Owner-key passphrase: ', { echo: false }),
    );
    addTapflow(store, key, add, after);
    out(`allowed Tapflow in ${env} at ${relay} with ${tokenEnv}\n`);
  } finally {
    tty.close();
  }
}
