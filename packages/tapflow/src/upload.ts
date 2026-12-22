import { basename } from 'node:path';
import { assertBuildFile, openBuild } from './build-file.js';
import { TapflowUploadError } from './errors.js';
import {
  hasControl,
  ID_PATTERN,
  isTimerMs,
  redact,
  relayAddress,
} from './relay.js';

/** The longest label the relay accepts. */
export const MAX_LABEL_LENGTH = 100;
/** Upload time budget when the caller gives none. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const STATUSES = ['Backlog', 'In Progress', 'Done', 'Rejected'] as const;

/** Build status values the relay stores. */
export type BuildStatus = (typeof STATUSES)[number];

/** Input of {@link uploadBuild}. */
export type UploadOptions = {
  readonly relayUrl: string;
  readonly token: string;
  readonly file: string;
  readonly status?: BuildStatus;
  readonly label?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
};

/** The relay's answer to an accepted upload. */
export type UploadedBuild = { readonly id: string };

const STATUS_HINTS = new Map<number, [TapflowUploadError['kind'], string]>([
  [
    401,
    [
      'unauthorized',
      'The relay rejected the token; create a new personal access token.',
    ],
  ],
  [
    403,
    [
      'forbidden',
      'The token lacks the scope to upload builds; use a token with upload scope.',
    ],
  ],
  [
    413,
    [
      'file_too_large',
      'The relay refused the file as too large (limit 500 MB).',
    ],
  ],
  [
    415,
    [
      'remote_rejected',
      'The relay refused the file type; use an iOS simulator .app.zip or .tar.gz, or an Android .apk.',
    ],
  ],
  [429, ['rate_limited', 'The relay is rate limiting uploads; retry later.']],
]);

function assertFields(options: UploadOptions): void {
  if (options.token === '')
    throw new TapflowUploadError(
      'invalid_input',
      'The Tapflow token is empty.',
    );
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
  if (label.length > MAX_LABEL_LENGTH || hasControl(label))
    throw new TapflowUploadError(
      'invalid_input',
      `label must be at most ${MAX_LABEL_LENGTH} characters without control characters.`,
    );
}

async function readError(response: Response, token: string): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MAX_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return redact(
    Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString('utf8'),
    token,
  );
}

function errorText(body: string, token: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'string'
    )
      return redact(parsed.error, token).slice(0, 200);
  } catch {
    return '';
  }
  return '';
}

async function failure(response: Response, token: string): Promise<never> {
  const detail = errorText(await readError(response, token), token);
  const known = STATUS_HINTS.get(response.status);
  const suffix = detail === '' ? '' : ` (${detail})`;
  if (response.status >= 300 && response.status < 400)
    throw new TapflowUploadError(
      'redirect',
      `The relay answered with a redirect (${response.status}); redirects are not followed. Check the relay URL.`,
      response.status,
    );
  if (known !== undefined)
    throw new TapflowUploadError(
      known[0],
      `${known[1]}${suffix}`,
      response.status,
    );
  const kind = response.status >= 500 ? 'server' : 'remote_rejected';
  throw new TapflowUploadError(
    kind,
    `The relay answered ${response.status}${suffix}.`,
    response.status,
  );
}

async function parseId(
  response: Response,
  token: string,
): Promise<UploadedBuild> {
  const body = await readError(response, token);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new TapflowUploadError(
      'bad_response',
      'The relay answered without valid JSON.',
      response.status,
    );
  }
  if (typeof parsed === 'object' && parsed !== null && 'id' in parsed) {
    const raw = parsed.id;
    const id =
      typeof raw === 'string'
        ? raw
        : typeof raw === 'number' && Number.isSafeInteger(raw)
          ? String(raw)
          : '';
    if (ID_PATTERN.test(id)) return { id };
  }
  throw new TapflowUploadError(
    'bad_response',
    'The relay answered without a usable build id.',
    response.status,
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
 * @param options.relayUrl The relay's ws, wss, http or https address, without credentials.
 * @param options.timeoutMs Integer 1 to 2147483647; default 10 minutes.
 * @throws {TapflowUploadError} Any `kind` of {@link UploadErrorKind}; none carries the token.
 * @example
 * const { id } = await uploadBuild({ relayUrl: 'ws://relay.lan:8080', token, file: 'App.app.zip' });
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
  const address = relayAddress(options.relayUrl, 'upload');
  const signal = AbortSignal.timeout(
    options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
  );
  const blob = await within(signal, openBuild(options.file));
  const form = new FormData();
  form.append('file', blob, basename(options.file));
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
      error instanceof Error ? redact(error.message, token) : 'unknown error';
    throw new TapflowUploadError(
      'network',
      `The Tapflow relay connection failed: ${reason}. Check the relay URL and that it is running.`,
    );
  }
}
