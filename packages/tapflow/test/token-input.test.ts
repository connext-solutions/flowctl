import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  runFlows,
  safeReason,
  TapflowRunError,
  TapflowUploadError,
  uploadBuild,
  type ChildLike,
} from '../src/index.js';
import { base, FakeChild } from './fake-child.js';

const TOKEN = 'tflw_pat_supersecret';
let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tapflow-token-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const caught = async (work: Promise<unknown>): Promise<Error> => {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  return error as Error;
};
const shows = (error: Error, text: string): boolean =>
  `${error.message}\n${error.stack ?? ''}`.includes(text);

describe('a token with control characters is refused and never echoed', () => {
  it.each([
    'ab\ncdefghijklmnopqr',
    'ab\0cdefghijklmnopqr',
    'abcdefghij\u009bklmnop',
    '',
  ])('uploadBuild refuses %j', async (token) => {
    const file = join(dir, 'a.apk');
    await writeFile(file, 'x');
    const error = await caught(
      uploadBuild({
        buildRoot: dir,
        relayUrl: 'ws://127.0.0.1:1',
        token,
        file,
      }),
    );
    expect(error).toBeInstanceOf(TapflowUploadError);
    expect((error as TapflowUploadError).kind).toBe('invalid_input');
    for (const part of token.split(/[\0\n\u009b]/).filter((p) => p.length > 3))
      expect(shows(error, part)).toBe(false);
  });

  it.each(['ab\ncdefghijklmnopqr', 'ab\0cdefghijklmnopqr', ''])(
    'runFlows refuses %j without spawning',
    async (token) => {
      let spawned = 0;
      const error = await caught(
        runFlows({
          ...base,
          token,
          spawnImpl: (): ChildLike => {
            spawned += 1;
            return new FakeChild() as unknown as ChildLike;
          },
        }),
      );
      expect(error).toBeInstanceOf(TapflowRunError);
      expect(spawned).toBe(0);
      for (const part of token.split(/[\0\n]/).filter((p) => p.length > 3))
        expect(shows(error, part)).toBe(false);
    },
  );
});

describe('a token must look like a token', () => {
  const bad = [
    'tflw_pat_short',
    `tflw_pat_${'x'.repeat(10)} y`,
    'tflw_pat_abcdefg\u00a0hij',
    'tflw_pat_abcdefg\u0301hij',
    'tflw_pat_abcdefg\u200bhij',
    'tflw_pat_abcdefg\u2028hij',
    `tflw_pat_${'x'.repeat(520)}`,
  ];
  it.each(bad)('uploadBuild and runFlows refuse %j', async (token) => {
    const file = join(dir, 'a.apk');
    await writeFile(file, 'x');
    const up = await caught(
      uploadBuild({
        buildRoot: dir,
        relayUrl: 'ws://127.0.0.1:1',
        token,
        file,
      }),
    );
    expect((up as TapflowUploadError).kind).toBe('invalid_input');
    const ran = await caught(runFlows({ ...base, token }));
    expect((ran as TapflowRunError).kind).toBe('invalid_input');
  });

  it('refuses a 1 MB token quickly and accepts 16 and 512 characters', async () => {
    const started = performance.now();
    const huge = await caught(
      runFlows({ ...base, token: 'x'.repeat(1_000_000) }),
    );
    expect(huge).toBeInstanceOf(TapflowRunError);
    expect(performance.now() - started).toBeLessThan(100);
    for (const token of ['x'.repeat(16), 'x'.repeat(512)]) {
      const result = await runFlows({
        ...base,
        token,
        spawnImpl: () => {
          throw new Error('stop');
        },
      });
      expect(result.outcome).toBe('error');
    }
  });
});

describe('a file name is cleaned in messages', () => {
  it('does not echo control characters or a workflow command from the name', async () => {
    const file = join(dir, 'a\n::error::x.txt');
    await writeFile(file, 'x');
    const error = await caught(
      uploadBuild({
        buildRoot: dir,
        relayUrl: 'ws://127.0.0.1:1',
        token: TOKEN,
        file,
      }),
    );
    expect((error as TapflowUploadError).kind).toBe('unsupported_file');
    expect(error.message).not.toMatch(/\n/);
  });
});

describe('text from libraries is withheld when it holds the token or control characters', () => {
  it('replaces a fetch error that echoes the token', async () => {
    const file = join(dir, 'a.apk');
    await writeFile(file, 'x');
    const error = await caught(
      uploadBuild({
        buildRoot: dir,
        relayUrl: 'ws://127.0.0.1:1',
        token: TOKEN,
        file,
        fetchImpl: () =>
          Promise.reject(new Error(`bad header Bearer ${TOKEN}`)),
      }),
    );
    expect((error as TapflowUploadError).kind).toBe('network');
    expect(shows(error, 'supersecret')).toBe(false);
    expect(shows(error, 'bad header')).toBe(false);
    expect(error.message).toMatch(/details withheld/);
  });

  it('replaces a fetch error with a control character and keeps a clean one', async () => {
    const file = join(dir, 'a.apk');
    await writeFile(file, 'x');
    const run = (message: string): Promise<Error> =>
      caught(
        uploadBuild({
          buildRoot: dir,
          relayUrl: 'ws://127.0.0.1:1',
          token: TOKEN,
          file,
          fetchImpl: () => Promise.reject(new Error(message)),
        }),
      );
    expect((await run('boom\n::error::x')).message).toMatch(/withheld/);
    expect((await run('connect ECONNREFUSED')).message).toMatch(/ECONNREFUSED/);
  });

  it('replaces a spawn error that echoes the token in the run hint', async () => {
    const result = await runFlows({
      ...base,
      spawnImpl: () => {
        throw new Error(`spawn ${TOKEN} ENOENT`);
      },
    });
    expect(result.outcome).toBe('error');
    expect(result.hint).not.toContain('supersecret');
    expect(result.hint).toMatch(/withheld/);
  });

  it('safeReason keeps clean text and withholds the rest', () => {
    expect(safeReason('plain text', TOKEN)).toBe('plain text');
    expect(safeReason(`x ${TOKEN}`, TOKEN)).toMatch(/withheld/);
    expect(safeReason('a\u001b[31mb', TOKEN)).toMatch(/withheld/);
  });
});
