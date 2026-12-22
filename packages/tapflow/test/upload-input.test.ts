import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_BUILD_BYTES,
  TapflowUploadError,
  uploadBuild,
} from '../src/index.js';

const TOKEN = 'tflw_pat_supersecret';
const relay = 'ws://127.0.0.1:1';
let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tapflow-in-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const make = async (
  name: string,
  content = 'PK-build-bytes',
): Promise<string> => {
  const file = join(dir, name);
  await writeFile(file, content);
  return file;
};
const kindOf = async (p: Promise<unknown>): Promise<TapflowUploadError> => {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TapflowUploadError);
  return error as TapflowUploadError;
};

describe('uploadBuild input checks (nothing is sent)', () => {
  it('refuses an .ipa with a simulator hint and sends nothing', async () => {
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.ipa'),
      }),
    );
    expect(error.kind).toBe('unsupported_file');
    expect(error.message).toMatch(/simulator/);
  });

  it('refuses other types, missing files, directories and empty files', async () => {
    expect(
      (
        await kindOf(
          uploadBuild({
            buildRoot: dir,
            relayUrl: relay,
            token: TOKEN,
            file: await make('a.zip'),
          }),
        )
      ).kind,
    ).toBe('unsupported_file');
    expect(
      (
        await kindOf(
          uploadBuild({
            buildRoot: dir,
            relayUrl: relay,
            token: TOKEN,
            file: join(dir, 'none.apk'),
          }),
        )
      ).kind,
    ).toBe('invalid_input');
    await mkdir(join(dir, 'd.apk'));
    expect(
      (
        await kindOf(
          uploadBuild({
            buildRoot: dir,
            relayUrl: relay,
            token: TOKEN,
            file: join(dir, 'd.apk'),
          }),
        )
      ).kind,
    ).toBe('invalid_input');
    expect(
      (
        await kindOf(
          uploadBuild({
            buildRoot: dir,
            relayUrl: relay,
            token: TOKEN,
            file: await make('e.apk', ''),
          }),
        )
      ).kind,
    ).toBe('invalid_input');
  });

  it('refuses a symlinked build file', async () => {
    const real = await make('real.apk');
    const link = join(dir, 'link.apk');
    await symlink(real, link);
    expect(
      (
        await kindOf(
          uploadBuild({
            buildRoot: dir,
            relayUrl: relay,
            token: TOKEN,
            file: link,
          }),
        )
      ).kind,
    ).toBe('invalid_input');
  });

  it('refuses a file over the size cap without reading it', async () => {
    const file = await make('big.apk');
    await truncate(file, MAX_BUILD_BYTES + 1);
    expect(
      (
        await kindOf(
          uploadBuild({ buildRoot: dir, relayUrl: relay, token: TOKEN, file }),
        )
      ).kind,
    ).toBe('file_too_large');
  });

  it('validates label, status, token and relay URL before any request', async () => {
    const file = await make('a.apk');
    const base = { relayUrl: relay, token: TOKEN, file };
    expect(
      (
        await kindOf(
          uploadBuild({ buildRoot: dir, ...base, label: 'x'.repeat(101) }),
        )
      ).kind,
    ).toBe('invalid_input');
    expect(
      (await kindOf(uploadBuild({ buildRoot: dir, ...base, label: 'a\nb' })))
        .kind,
    ).toBe('invalid_input');
    for (const label of ['a\u009bb', 'a\u202eb', 'a\u200bb'])
      expect(
        (await kindOf(uploadBuild({ buildRoot: dir, ...base, label }))).kind,
      ).toBe('invalid_input');
    expect(
      (
        await kindOf(
          uploadBuild({ buildRoot: dir, ...base, status: 'Nope' as 'Done' }),
        )
      ).kind,
    ).toBe('invalid_input');
    expect(
      (await kindOf(uploadBuild({ buildRoot: dir, ...base, token: '' }))).kind,
    ).toBe('invalid_input');
    expect(
      (
        await kindOf(
          uploadBuild({ buildRoot: dir, ...base, relayUrl: 'ws://u:p@host' }),
        )
      ).kind,
    ).toBe('invalid_input');
  });

  it('refuses bad timeouts before reading the file', async () => {
    const file = await make('t.apk');
    for (const timeoutMs of [0, -5, 1.5, Number.NaN, Infinity, 2 ** 31])
      expect(
        (
          await kindOf(
            uploadBuild({
              buildRoot: dir,
              relayUrl: relay,
              token: TOKEN,
              file,
              timeoutMs,
            }),
          )
        ).kind,
      ).toBe('invalid_input');
  });

  it('refuses a relay URL with a literal ? or #', async () => {
    const file = await make('q.apk');
    for (const relayUrl of ['ws://h?a=1', 'ws://h#x', 'ws://h/?'])
      expect(
        (
          await kindOf(
            uploadBuild({ buildRoot: dir, relayUrl, token: TOKEN, file }),
          )
        ).kind,
      ).toBe('invalid_input');
  });

  it('says why a symlink is refused', async () => {
    const real = await make('r2.apk');
    await symlink(real, join(dir, 'l2.apk'));
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: join(dir, 'l2.apk'),
      }),
    );
    expect(error.message).toMatch(/symbolic link/);
  });

  it('refuses a FIFO promptly without opening it', async () => {
    const fifo = join(dir, 'f.apk');
    execFileSync('mkfifo', [fifo]);
    const started = Date.now();
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: fifo,
      }),
    );
    expect(error.kind).toBe('invalid_input');
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('refuses Windows', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const error = await kindOf(
        uploadBuild({
          buildRoot: dir,
          relayUrl: relay,
          token: TOKEN,
          file: await make('w.apk'),
        }),
      );
      expect(error.kind).toBe('unsupported_platform');
    } finally {
      if (original !== undefined)
        Object.defineProperty(process, 'platform', original);
    }
  });
});
