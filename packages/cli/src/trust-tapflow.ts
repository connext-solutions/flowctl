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

const isIn = (
  s: TrustedTapflow | undefined,
  g: TrustedTapflow['grants'][number],
): boolean =>
  s?.grants.some((x) => JSON.stringify(x) === JSON.stringify(g)) === true;

const WELL_KNOWN_SECRET =
  /^(?:AWS_.*|.*_SECRET_ACCESS_KEY|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY)$/;

/** True for a variable name that usually holds a cloud or API secret, not a Tapflow token. */
export const isWellKnownSecretName = (name: string): boolean =>
  WELL_KNOWN_SECRET.test(name);

/**
 * The text the owner confirms: the grants before and after, the token variable, and a loud warning for a variable that
 * is usually a cloud or API secret.
 */
export function tapflowScreen(
  before: TrustedTapflow | undefined,
  after: TrustedTapflow,
  added: { origin: string; tokenEnv: string; envName: string },
): string {
  const warn = isWellKnownSecretName(added.tokenEnv)
    ? `WARNING: ${added.tokenEnv} usually holds a cloud or API secret. Its value will be sent to ${added.origin}. Use a variable that holds only the Tapflow token.\n`
    : '';
  return displayText(
    `\nTapflow on this machine, now:\n${show(before)}after:\n${show(after)}NEW GRANT: env ${added.envName}, relay ${added.origin}, token variable ${added.tokenEnv}\n${warn}Tapflow uploads your build and sends the value of ${added.tokenEnv} to ${added.origin}; allow only a relay you run, and a variable that holds only its token.\n`,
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
