import { basename, resolve } from 'node:path';
import { cleanText } from './clean-text.js';
import { confine, realRoot, type Fail } from './confine.js';
import { assertBuildFile, openBuild } from './build-file.js';
import { TapflowUploadError } from './errors.js';
import { safeReason } from './redact.js';
import { failure, parseId, type UploadedBuild } from './upload-response.js';
import {
  isTimerMs,
  isUsableToken,
  TOKEN_REFUSED,
  relayAddress,
} from './relay.js';

/** The longest label the relay accepts. */
export const MAX_LABEL_LENGTH = 100;
/** Upload time budget when the caller gives none. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const STATUSES = ['Backlog', 'In Progress', 'Done', 'Rejected'] as const;

export type { UploadedBuild };

/** Build status values the relay stores. */
export type BuildStatus = (typeof STATUSES)[number];

/** Input of {@link uploadBuild}. */
export type UploadOptions = {
  readonly relayUrl: string;
  readonly token: string;
  /** Required: the absolute directory the build file must be inside. */
  readonly buildRoot: string;
  /** The build file, absolute or relative to `buildRoot`; it must resolve inside it. */
  readonly file: string;
  readonly status?: BuildStatus;
  readonly label?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
};

function assertFields(options: UploadOptions): void {
  if (!isUsableToken(options.token))
    throw new TapflowUploadError('invalid_input', TOKEN_REFUSED);
  if (options.status !== undefined && !STATUSES.includes(options.status))
    throw new TapflowUploadError(
      'invalid_input',
      `status must be one of ${STATUSES.join(', ')}.`,
    );
  if (options.timeoutMs !== undefined && !isTimerMs(options.timeoutMs))
    throw new TapflowUploadError(
      'invalid_input',
      'timeoutMs must be an integer from 1 to 2147483647.',
    );
  const label = options.label;
  if (label === undefined) return;
  if (label.length > MAX_LABEL_LENGTH || cleanText(label) !== label)
    throw new TapflowUploadError(
      'invalid_input',
      `label must be at most ${MAX_LABEL_LENGTH} characters without control characters.`,
    );
}

/**
 * Rejects with a `timeout` error when `signal` aborts before `work` settles.
 *
 * @remarks A file open that hangs (a network mount) cannot be cancelled, but the caller is released.
 */
function within<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void =>
      reject(
        new TapflowUploadError(
          'timeout',
          'The upload did not finish in time; check the relay or raise the timeout.',
        ),
      );
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

/**
 * Uploads a mobile build to a Tapflow relay and returns its build id.
 *
 * @remarks The file is read from disk as a file-backed blob, never loaded whole. Redirects are not followed, so
 * the bearer token cannot leave for another host. The token is sent only in the `Authorization` header and is
 * masked in every message. With a plain `ws:` or `http:` relay the token and the build travel in cleartext on
 * that network. The timeout covers opening the file, the request and reading the answer; a failure while reading it
 * is a `network` or `timeout` error, never a raw exception.
 * @param options.buildRoot Absolute directory; `file` must be inside it, with no symbolic link on the way.
 * @param options.relayUrl The relay's ws, wss, http or https address, without credentials.
 * @param options.timeoutMs Integer 1 to 2147483647; default 10 minutes.
 * @throws {TapflowUploadError} Any `kind` of {@link UploadErrorKind}; none carries the token.
 * @example
 * const { id } = await uploadBuild({ relayUrl: 'ws://relay.lan:8080', token, buildRoot: '/work/builds', file: 'App.app.zip' });
 */
export async function uploadBuild(
  options: UploadOptions,
): Promise<UploadedBuild> {
  const { token } = options;
  assertFields(options);
  if (process.platform === 'win32')
    throw new TapflowUploadError(
      'unsupported_platform',
      'uploadBuild needs POSIX file semantics and does not support Windows; run it on macOS or Linux.',
    );
  assertBuildFile(options.file);
  const refuse: Fail = (message) => {
    throw new TapflowUploadError('invalid_input', message);
  };
  const root = await realRoot(options.buildRoot, 'buildRoot', refuse, false);
  const file = await confine(root, options.file, {
    lexical: resolve(options.buildRoot),
    what: 'The build file',
    kind: 'file',
    fail: refuse,
    mustExist: true,
  });
  const address = relayAddress(options.relayUrl, 'upload');
  const signal = AbortSignal.timeout(
    options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
  );
  const blob = await within(signal, openBuild(file, signal));
  const form = new FormData();
  form.append('file', blob, basename(file));
  if (options.status !== undefined) form.append('status', options.status);
  if (options.label !== undefined) form.append('label', options.label);
  const send = options.fetchImpl ?? fetch;
  try {
    const response = await send(`${address.http}/api/v1/builds`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      redirect: 'manual',
      signal,
    });
    if (
      response.status >= 200 &&
      response.status < 300 &&
      response.type !== 'opaqueredirect'
    )
      return await parseId(response, token);
    return await failure(response, token);
  } catch (error) {
    if (error instanceof TapflowUploadError) throw error;
    if (signal.aborted)
      throw new TapflowUploadError(
        'timeout',
        'The upload did not finish in time; check the relay or raise the timeout.',
      );
    const reason =
      error instanceof Error
        ? safeReason(error.message, token)
        : 'unknown error';
    throw new TapflowUploadError(
      'network',
      `The Tapflow relay connection failed: ${reason}. Check the relay URL and that it is running.`,
    );
  }
}
