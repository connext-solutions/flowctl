import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JunitParseError,
  readJunitFile,
  TapflowUploadError,
  uploadBuild,
} from '../src/index.js';
import { openRegularFile } from '../src/safe-file.js';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tapflow-safe-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('openRegularFile refuses shared and unsupported files', () => {
  it('refuses a file with a second hard link', async () => {
    const file = join(dir, 'a.xml');
    await writeFile(file, '<x/>');
    await link(file, join(dir, 'b.xml'));
    expect(await openRegularFile(file)).toEqual({
      status: 'refused',
      reason: 'hardlinked',
    });
    await expect(readJunitFile(file)).rejects.toBeInstanceOf(JunitParseError);
  });

  it('refuses a hard-linked build without sending', async () => {
    const file = join(dir, 'a.apk');
    await writeFile(file, 'x');
    await link(file, join(dir, 'b.apk'));
    const error = await uploadBuild({
      buildRoot: dir,
      relayUrl: 'ws://127.0.0.1:1',
      token: 'tflw_pat_abcdefgh',
      file,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(TapflowUploadError);
    expect((error as Error).message).toMatch(/hard link/);
  });

  it('opens a plain file and reports its link count as one', async () => {
    const file = join(dir, 'a.xml');
    await writeFile(file, '<x/>');
    const opened = await openRegularFile(file);
    expect(opened.status).toBe('ok');
    if (opened.status === 'ok') await opened.handle.close();
  });

  it('refuses on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    expect(await openRegularFile(join(dir, 'x'))).toEqual({
      status: 'refused',
      reason: 'unopenable',
    });
    await expect(readJunitFile(join(dir, 'x'))).rejects.toBeInstanceOf(
      JunitParseError,
    );
  });
});
