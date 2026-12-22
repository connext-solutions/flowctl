import { openAsBlob } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import { TapflowUploadError } from './errors.js';
import { hasControl, redact, relayAddress } from './relay.js';

/** The largest build the relay accepts, in bytes. */
export const MAX_BUILD_BYTES = 500 * 1024 * 1024;
/** The longest label the relay accepts. */
export const MAX_LABEL_LENGTH = 100;
/** Upload time budget when the caller gives none. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const STATUSES = ['Backlog', 'In Progress', 'Done', 'Rejected'] as const;
const EXTENSIONS = ['.app.zip', '.tar.gz', '.tgz', '.apk'];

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
      'remote_rejected',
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

/**
 * Checks a file name against the formats the relay accepts.
 *
 * @throws {TapflowUploadError} `unsupported_file`, with a hint for `.ipa`.
 */
export function assertBuildFile(file: string): void {
  const name = basename(file).toLowerCase();
  if (name.endsWith('.ipa'))
    throw new TapflowUploadError(
      'unsupported_file',
      'An .ipa is built for a device and cannot run in the simulator. Build for the iOS simulator and upload the .app as .app.zip or .tar.gz.',
    );
  if (!EXTENSIONS.some((ext) => name.endsWith(ext)))
    throw new TapflowUploadError(
      'unsupported_file',
      `Unsupported build file ${basename(file)}. Use an iOS simulator .app.zip or .tar.gz, or an Android .apk.`,
    );
}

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

function errorText(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'string'
    )
      return parsed.error.slice(0, 200);
  } catch {
    return '';
  }
  return '';
}

async function failure(response: Response, token: string): Promise<never> {
  const detail = errorText(await readError(response, token));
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
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null && 'id' in parsed) {
      const id = parsed.id;
      if (typeof id === 'string' && id !== '') return { id };
      if (typeof id === 'number') return { id: String(id) };
    }
  } catch {
    throw new TapflowUploadError(
      'bad_response',
      'The relay answered without valid JSON.',
      response.status,
    );
  }
  throw new TapflowUploadError(
    'bad_response',
    'The relay answered without a build id.',
    response.status,
  );
}

/**
 * Uploads a mobile build to a Tapflow relay and returns its build id.
 *
 * @remarks The file is read from disk as a file-backed blob, never loaded whole. Redirects are not followed, so
 * the bearer token cannot leave for another host. The token is sent only in the `Authorization` header and is
 * masked in every message.
 * @param options.relayUrl The relay's ws, wss, http or https address, without credentials.
 * @throws {TapflowUploadError} Any `kind` of {@link UploadErrorKind}; none carries the token.
 * @example
 * const { id } = await uploadBuild({ relayUrl: 'ws://relay.lan:8080', token, file: 'App.app.zip' });
 */
export async function uploadBuild(
  options: UploadOptions,
): Promise<UploadedBuild> {
  const { token } = options;
  assertFields(options);
  assertBuildFile(options.file);
  const address = relayAddress(options.relayUrl, 'upload');
  let size: number;
  try {
    const info = await lstat(options.file);
    if (!info.isFile()) throw new Error('not a file');
    size = info.size;
  } catch {
    throw new TapflowUploadError(
      'invalid_input',
      `Build file ${basename(options.file)} was not found or is not a regular file.`,
    );
  }
  if (size === 0 || size > MAX_BUILD_BYTES)
    throw new TapflowUploadError(
      'file_too_large',
      size === 0
        ? 'The build file is empty.'
        : `The build file is ${size} bytes; the relay accepts at most ${MAX_BUILD_BYTES}.`,
    );
  const form = new FormData();
  form.append('file', await openAsBlob(options.file), basename(options.file));
  if (options.status !== undefined) form.append('status', options.status);
  if (options.label !== undefined) form.append('label', options.label);
  const send = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(
    options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
  );
  let response: Response;
  try {
    response = await send(`${address.http}/api/v1/builds`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      redirect: 'manual',
      signal,
    });
  } catch (error) {
    if (signal.aborted)
      throw new TapflowUploadError(
        'timeout',
        'The upload did not finish in time; check the relay or raise the timeout.',
      );
    const reason =
      error instanceof Error ? redact(error.message, token) : 'unknown error';
    throw new TapflowUploadError(
      'network',
      `Could not reach the Tapflow relay: ${reason}. Check the relay URL and that it is running.`,
    );
  }
  if (
    response.status >= 200 &&
    response.status < 300 &&
    response.type !== 'opaqueredirect'
  )
    return parseId(response, token);
  return failure(response, token);
}
