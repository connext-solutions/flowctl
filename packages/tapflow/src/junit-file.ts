import { bad, MAX_JUNIT_BYTES } from './junit-types.js';
import { openRegularFile } from './safe-file.js';

/**
 * Reads a JUnit report file with a hard size bound, so a hostile or runaway file is never loaded whole.
 *
 * @remarks The path must be a regular file: a symbolic link, FIFO, device or directory is `unreadable`
 * without being opened (see `openRegularFile`), so nothing blocks.
 * @returns The text, or `undefined` when the file does not exist.
 * @throws {JunitParseError} `too_large` over 512 KB; `unreadable` for anything that is not a regular file or
 * cannot be read.
 */
export async function readJunitFile(path: string): Promise<string | undefined> {
  const opened = await openRegularFile(path);
  if (opened.status === 'missing') return undefined;
  if (opened.status === 'refused')
    return bad(
      'unreadable',
      'The JUnit report is not a readable regular file.',
    );
  const { handle, size } = opened;
  try {
    if (size > MAX_JUNIT_BYTES)
      return bad(
        'too_large',
        `The JUnit report is larger than ${MAX_JUNIT_BYTES} bytes.`,
      );
    const buffer = Buffer.alloc(MAX_JUNIT_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_JUNIT_BYTES)
      return bad(
        'too_large',
        `The JUnit report is larger than ${MAX_JUNIT_BYTES} bytes.`,
      );
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch (error) {
    if (error instanceof Error && error.name === 'JunitParseError') throw error;
    return bad('unreadable', 'The JUnit report cannot be read.');
  } finally {
    await handle.close();
  }
}
