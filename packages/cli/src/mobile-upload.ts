import { closeSync } from 'node:fs';
import { ConfigError, type LoadedConfig, openContained } from '@flowctl/core';
import {
  type BuildStatus,
  MAX_BUILD_BYTES,
  uploadBuild,
} from '@flowctl/tapflow';
import type { Values } from './argv.js';
import type { CliDeps } from './deps.js';
import {
  failClosed,
  type MobileTarget,
  mobileTarget,
  timeoutMs,
  wholeBuildId,
} from './mobile-target.js';
import { terminalSafe } from './summary.js';

/** The build statuses the relay stores; `--status` must be one of them. */
const STATUSES: readonly BuildStatus[] = [
  'Backlog',
  'In Progress',
  'Done',
  'Rejected',
];

/** The seconds an upload may take when `--timeout` is left out. */
export const UPLOAD_SECONDS = 600;

/**
 * Checks of `mobile upload` that need no config, store or file.
 *
 * @throws {ConfigError} for a bad `--timeout` or `--status`.
 */
export function checkUploadOptions(values: Values): void {
  timeoutMs(values.timeout, UPLOAD_SECONDS);
  checkLabelStatus(values);
}

/**
 * Checks `--label` (at most 100 characters, no control or format character) and `--status`, for every command that
 * can upload.
 *
 * @throws {ConfigError} for each refusal.
 */
export function checkLabelStatus(values: Values): void {
  if (values.status !== undefined && !STATUSES.some((s) => s === values.status))
    throw new ConfigError(`--status must be one of ${STATUSES.join(', ')}`);
  if (
    values.label !== undefined &&
    (values.label.length > 100 || /[\p{Cc}\p{Cf}]/u.test(values.label))
  )
    throw new ConfigError(
      '--label must be at most 100 characters without control characters',
    );
}

/** `fetch` that is also cancelled by `signal`, so a stop signal ends the request instead of leaving a socket open. */
const abortableFetch =
  (signal: AbortSignal): typeof fetch =>
  (input, init) =>
    fetch(input, {
      ...init,
      signal:
        init?.signal === undefined || init.signal === null
          ? signal
          : AbortSignal.any([init.signal, signal]),
    });

/**
 * Uploads the configured build to the granted relay and returns its build id.
 *
 * @remarks The file is opened with `openContained` (no link, one hard link, a regular file inside the config
 *   directory, at most the relay's limit) only to validate it and get its real path; the descriptor is closed at
 *   once and the package opens the path again under its own checks (ADR 0051 decision 9).
 * @throws {ConfigError} when there is no `tapflow.build`, the file is refused, or the upload fails; the message
 *   never holds the token.
 */
export async function uploadConfigured(
  target: MobileTarget,
  values: Values,
  deps: CliDeps,
  signal?: AbortSignal,
): Promise<string> {
  const { res, token } = target;
  if (res.build === undefined)
    throw new ConfigError(
      'tapflow.build is not set in flowctl.config.yaml; there is no build to upload.',
    );
  const { path } = res.build;
  const status = STATUSES.find((s) => s === values.status);
  if (values.status !== undefined && status === undefined)
    throw new ConfigError(`--status must be one of ${STATUSES.join(', ')}`);
  const send = deps.uploadBuild ?? uploadBuild;
  return failClosed(token, 'upload', async () => {
    const opened = openContained(path, {
      root: res.root,
      maxBytes: MAX_BUILD_BYTES,
    });
    closeSync(opened.fd);
    const uploaded = await send({
      relayUrl: res.relayUrl,
      token,
      buildRoot: res.root,
      file: opened.path,
      timeoutMs: timeoutMs(values.timeout, UPLOAD_SECONDS),
      ...(values.label === undefined ? {} : { label: values.label }),
      ...(status === undefined ? {} : { status }),
      ...(signal === undefined ? {} : { fetchImpl: abortableFetch(signal) }),
    });
    return wholeBuildId(uploaded.id, 'The build id the relay returned');
  });
}

/**
 * `flowctl mobile upload`: uploads the configured build to the Tapflow relay the owner granted and prints
 * `build: <id>` on stdout.
 *
 * @returns 0; every failure is thrown as an error that ends in exit 2.
 */
export async function mobileUpload(
  cfg: LoadedConfig,
  values: Values,
  deps: CliDeps,
  write: (text: string) => void,
): Promise<number> {
  const id = await uploadConfigured(
    mobileTarget(cfg, values, deps),
    values,
    deps,
  );
  write(`build: ${terminalSafe(id, 200, true)}\n`);
  return 0;
}
