import { constants, openAsBlob } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename } from 'node:path';
import { TapflowUploadError } from './errors.js';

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
      `Unsupported build file ${basename(file)}. Use an iOS simulator .app.zip or .tar.gz, or an Android .apk.`,
    );
}

const refuse = (message: string): never => {
  throw new TapflowUploadError('invalid_input', message);
};

/**
 * Opens the build file as a file-backed blob after checking it is a regular, non-empty file within the cap.
 *
 * @remarks The path is refused when it is a symbolic link, opened with `O_NOFOLLOW`, and measured on the open
 * descriptor; the blob must have the same size and the path the same device and inode afterwards, so a file
 * swapped between the check and the upload is refused. A symbolic link in a parent directory is not detected.
 */
export async function openBuild(file: string): Promise<Blob> {
  const name = basename(file);
  let before;
  try {
    before = await lstat(file);
  } catch {
    return refuse(`Build file ${name} was not found.`);
  }
  if (before.isSymbolicLink())
    return refuse(
      `Build file ${name} is a symbolic link; pass the real file path.`,
    );
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return refuse(`Build file ${name} cannot be opened.`);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile())
      return refuse(`Build file ${name} is not a regular file.`);
    if (info.size === 0) return refuse(`Build file ${name} is empty.`);
    if (info.size > MAX_BUILD_BYTES)
      throw new TapflowUploadError(
        'file_too_large',
        `The build file is ${info.size} bytes; the relay accepts at most ${MAX_BUILD_BYTES}.`,
      );
    const blob = await openAsBlob(file);
    const after = await lstat(file);
    if (
      after.ino !== info.ino ||
      after.dev !== info.dev ||
      blob.size !== info.size
    )
      return refuse(`Build file ${name} changed while it was being prepared.`);
    return blob;
  } finally {
    await handle.close();
  }
}
