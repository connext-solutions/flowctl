import { open } from 'node:fs/promises';
import { bad, JunitParseError, MAX_JUNIT_BYTES } from './junit-types.js';

/**
 * Reads a JUnit report file with a hard size bound, so a hostile or runaway file is never loaded whole.
 *
 * @returns The text, or `undefined` when the file does not exist.
 * @throws {JunitParseError} `too_large` over 512 KB; `unreadable` for anything that is not a regular file or
 * cannot be read.
 */
export async function readJunitFile(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    return bad('unreadable', 'The JUnit report cannot be opened.');
  }
  try {
    const info = await handle.stat();
    if (!info.isFile())
      return bad('unreadable', 'The JUnit report is not a regular file.');
    if (info.size > MAX_JUNIT_BYTES)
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
    if (error instanceof JunitParseError) throw error;
    return bad('unreadable', 'The JUnit report cannot be read.');
  } finally {
    await handle.close();
  }
}
