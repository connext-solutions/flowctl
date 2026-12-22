/** Why a build upload was refused or failed; every kind has a hint a person can act on. */
export type UploadErrorKind =
  | 'invalid_input'
  | 'unsupported_file'
  | 'file_too_large'
  | 'unauthorized'
  | 'forbidden'
  | 'remote_rejected'
  | 'rate_limited'
  | 'redirect'
  | 'network'
  | 'timeout'
  | 'server'
  | 'bad_response'
  | 'unsupported_platform';

/** Why a Tapflow run could not be started from the given options. */
export type RunErrorKind = 'invalid_input' | 'unsupported_platform';

/**
 * A build upload that did not produce a build id.
 *
 * @remarks The message never contains the token: every text that came from the network or the options is
 * passed through `redact` first.
 */
export class TapflowUploadError extends Error {
  override readonly name = 'TapflowUploadError';

  constructor(
    readonly kind: UploadErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Options for a Tapflow run that are unusable; nothing was spawned. */
export class TapflowRunError extends Error {
  override readonly name = 'TapflowRunError';

  constructor(
    readonly kind: RunErrorKind,
    message: string,
  ) {
    super(message);
  }
}
