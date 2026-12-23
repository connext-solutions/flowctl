import { TapflowUploadError } from './errors.js';
import { redact } from './redact.js';
import { ID_PATTERN } from './relay.js';

const MAX_BODY_BYTES = 64 * 1024;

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

export async function failure(
  response: Response,
  token: string,
): Promise<never> {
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

export async function parseId(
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
