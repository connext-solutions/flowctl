import type { TrustStore } from '@flowctl/core';

/** What the CLI takes from its caller; the bin passes the owner's default store, a test an injected one. */
export interface CliDeps {
  openStore: () => TrustStore | undefined;
  /**
   * Test seam, never set by the real CLI: skips the up-front terminal check of an interactive command, so a test can
   * reach the validation the command makes before it opens `/dev/tty` (which then still ends `tty_required`).
   */
  skipTtyCheck?: true;
  /**
   * The process environment a command may read, given once by `main`. Only `mobile upload` and `mobile run` read it:
   * the Tapflow token variable the trust store granted, and the names `runFlows` lets a child inherit. Absent means empty.
   */
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * Test seam, never set by the real CLI, by an environment variable, a flag or the config: the executable that
   * `mobile run` starts instead of `tapflow` from the PATH.
   */
  tapflowBin?: string;
}
