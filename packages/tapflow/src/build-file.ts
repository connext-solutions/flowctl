import { openAsBlob } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import { cleanText } from './clean-text.js';
import { TapflowUploadError } from './errors.js';
import { openRegularFile } from './safe-file.js';

/** The largest build the relay accepts, in bytes. */
export const MAX_BUILD_BYTES = 500 * 1024 * 1024;
const EXTENSIONS = ['.app.zip', '.tar.gz', '.tgz', '.apk'];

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
      `Unsupported build file ${displayName(file)}. Use an iOS simulator .app.zip or .tar.gz, or an Android .apk.`,
    );
}

const displayName = (file: string): string => cleanText(basename(file));

const stopIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true)
    throw new TapflowUploadError(
      'timeout',
      'The upload did not finish in time; check the relay or raise the timeout.',
    );
};

const refuse = (message: string): never => {
  throw new TapflowUploadError('invalid_input', message);
};

/**
 * Opens the build file as a file-backed blob after checking it is a regular, non-empty file within the cap.
 *
 * @remarks Uses `openRegularFile`: a symbolic link or anything that is not a regular file (a FIFO included)
 * is refused before the open, and the open is non-blocking and does not follow links. The blob must have the
 * size of the open descriptor and the path the same device and inode afterwards, so a file swapped between
 * the check and the upload is refused. A symbolic link in a parent directory is not detected. POSIX only:
 * `uploadBuild` refuses Windows.
 */
export async function openBuild(
  file: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const name = displayName(file);
  const opened = await openRegularFile(file);
  if (opened.status === 'missing')
    return refuse(`Build file ${name} was not found.`);
  if (opened.status === 'refused')
    return refuse(
      opened.reason === 'symlink'
        ? `Build file ${name} is a symbolic link; pass the real file path.`
        : opened.reason === 'hardlinked'
          ? `Build file ${name} has more than one hard link; pass a file that is not shared.`
          : opened.reason === 'changed'
            ? `Build file ${name} changed while it was being prepared.`
            : `Build file ${name} is not a regular file that can be opened.`,
    );
  const { handle, size, dev, ino } = opened;
  try {
    stopIfAborted(signal);
    if (size === 0) return refuse(`Build file ${name} is empty.`);
    if (size > MAX_BUILD_BYTES)
      throw new TapflowUploadError(
        'file_too_large',
        `The build file is ${size} bytes; the relay accepts at most ${MAX_BUILD_BYTES}.`,
      );
    const blob = await openAsBlob(file);
    const after = await lstat(file);
    stopIfAborted(signal);
    if (after.ino !== ino || after.dev !== dev || blob.size !== size)
      return refuse(`Build file ${name} changed while it was being prepared.`);
    return blob;
  } finally {
    await handle.close();
  }
}
