import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TapflowUploadError, uploadBuild } from '../src/index.js';

const TOKEN = 'tflw_pat_supersecret';
let root = '';
let dir = '';
let outside = '';
let sent = 0;
const fetchImpl = (): Promise<Response> => {
  sent += 1;
  return Promise.resolve(new Response('{"id":"b1"}', { status: 200 }));
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tapflow-bro-'));
  dir = join(root, 'builds');
  outside = join(root, 'outside');
  await mkdir(dir);
  await mkdir(outside);
  await writeFile(join(outside, 'x.apk'), 'x');
  await writeFile(join(dir, 'ok.apk'), 'x');
  sent = 0;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const attempt = (file: string, buildRoot = dir): Promise<unknown> =>
  uploadBuild({
    relayUrl: 'ws://127.0.0.1:1',
    token: TOKEN,
    buildRoot,
    file,
    fetchImpl,
  }).then(
    (value) => value,
    (e: unknown) => e,
  );

describe('the build file is confined to buildRoot', () => {
  it.each([
    '/home/runner/.aws/credentials.apk',
    '../outside/x.apk',
    'missing.apk',
  ])('refuses %s without sending', async (file) => {
    const error = await attempt(file);
    expect(error).toBeInstanceOf(TapflowUploadError);
    expect((error as TapflowUploadError).kind).toBe('invalid_input');
    expect(sent).toBe(0);
  });

  it('refuses a symbolic link in a parent and a link as the file', async () => {
    await symlink(outside, join(dir, 'link'));
    await symlink(join(outside, 'x.apk'), join(dir, 'l.apk'));
    for (const file of ['link/x.apk', 'l.apk'])
      expect((await attempt(file)) instanceof TapflowUploadError).toBe(true);
    expect(sent).toBe(0);
  });

  it('refuses a missing or relative buildRoot', async () => {
    expect(
      (await attempt('ok.apk', join(root, 'nope'))) instanceof
        TapflowUploadError,
    ).toBe(true);
    expect(
      (await attempt('ok.apk', 'builds')) instanceof TapflowUploadError,
    ).toBe(true);
  });

  it('accepts a relative and an absolute path inside the root', async () => {
    expect(await attempt('ok.apk')).toEqual({ id: 'b1' });
    expect(await attempt(join(dir, 'ok.apk'))).toEqual({ id: 'b1' });
  });
});
