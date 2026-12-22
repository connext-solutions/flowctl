import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';

/** Outcome of {@link openRegularFile}. */
export type OpenedFile =
  | {
      readonly status: 'ok';
      readonly handle: FileHandle;
      readonly size: number;
      readonly dev: number;
      readonly ino: number;
    }
  | { readonly status: 'missing' }
  | {
      readonly status: 'refused';
      readonly reason:
        | 'symlink'
        | 'not_regular'
        | 'unopenable'
        | 'changed'
        | 'hardlinked';
    };

/**
 * Opens a path only when it is a regular file, without ever blocking on it or following a link.
 *
 * @remarks `lstat` first: a symbolic link, FIFO, socket, device or directory is refused before any `open`, so
 * a FIFO cannot hang the caller. The open then uses `O_RDONLY | O_NONBLOCK | O_NOFOLLOW` and the descriptor is
 * measured with `fstat`; a different device or inode than the `lstat` saw is refused (`changed`). The caller
 * closes `handle`. A file with more than one hard link is refused (`hardlinked`). Windows, or a platform without `O_NOFOLLOW`, is refused (`unopenable`). A symbolic link in a parent directory is not detected here.
 */
export async function openRegularFile(path: string): Promise<OpenedFile> {
  if (process.platform === 'win32' || typeof constants.O_NOFOLLOW !== 'number')
    return { status: 'refused', reason: 'unopenable' };
  let before;
  try {
    before = await lstat(path);
  } catch (error) {
    const missing =
      error instanceof Error && 'code' in error && error.code === 'ENOENT';
    return missing
      ? { status: 'missing' }
      : { status: 'refused', reason: 'unopenable' };
  }
  if (before.isSymbolicLink()) return { status: 'refused', reason: 'symlink' };
  if (!before.isFile()) return { status: 'refused', reason: 'not_regular' };
  if (before.nlink > 1) return { status: 'refused', reason: 'hardlinked' };
  let handle: FileHandle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
  } catch {
    return { status: 'refused', reason: 'unopenable' };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      return { status: 'refused', reason: 'not_regular' };
    }
    if (info.nlink > 1) {
      await handle.close();
      return { status: 'refused', reason: 'hardlinked' };
    }
    if (info.ino !== before.ino || info.dev !== before.dev) {
      await handle.close();
      return { status: 'refused', reason: 'changed' };
    }
    return {
      status: 'ok',
      handle,
      size: info.size,
      dev: info.dev,
      ino: info.ino,
    };
  } catch {
    await handle.close().catch(() => undefined);
    return { status: 'refused', reason: 'unopenable' };
  }
}
