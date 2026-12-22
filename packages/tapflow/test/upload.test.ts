import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_BUILD_BYTES,
  TapflowUploadError,
  uploadBuild,
} from '../src/index.js';

const TOKEN = 'tflw_pat_supersecret';
type Seen = {
  url?: string;
  method?: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
};
type Handler = (res: ServerResponse) => void;

let server: Server;
let relay = '';
let seen: Seen[] = [];
let handler: Handler = (res) => res.end('{}');
let dir = '';

beforeEach(async () => {
  seen = [];
  handler = (res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'bld_1' }));
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      handler(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  relay = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = await mkdtemp(join(tmpdir(), 'tapflow-up-'));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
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

describe('uploadBuild', () => {
  it('posts a multipart file with the bearer token and returns the id', async () => {
    const file = await make('App.app.zip');
    const result = await uploadBuild({
      relayUrl: relay,
      token: TOKEN,
      file,
      status: 'In Progress',
      label: 'pr-12',
    });
    expect(result).toEqual({ id: 'bld_1' });
    const [req] = seen;
    expect(req).toMatchObject({ method: 'POST', url: '/api/v1/builds' });
    expect(req?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(req?.headers['content-type']).toMatch(/^multipart\/form-data/);
    const body = req?.body.toString('latin1') ?? '';
    expect(body).toContain('name="file"; filename="App.app.zip"');
    expect(body).toContain('PK-build-bytes');
    expect(body).toContain('In Progress');
    expect(body).toContain('pr-12');
  });

  it('accepts the formats the relay lists', async () => {
    for (const name of ['a.tar.gz', 'a.tgz', 'a.apk', 'A.APP.ZIP']) {
      await expect(
        uploadBuild({ relayUrl: relay, token: TOKEN, file: await make(name) }),
      ).resolves.toEqual({ id: 'bld_1' });
    }
  });

  it('refuses an .ipa with a simulator hint and sends nothing', async () => {
    const error = await kindOf(
      uploadBuild({ relayUrl: relay, token: TOKEN, file: await make('a.ipa') }),
    );
    expect(error.kind).toBe('unsupported_file');
    expect(error.message).toMatch(/simulator/);
    expect(seen).toHaveLength(0);
  });

  it('refuses other types, missing files, directories and empty files', async () => {
    expect(
      (
        await kindOf(
          uploadBuild({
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
            relayUrl: relay,
            token: TOKEN,
            file: await make('e.apk', ''),
          }),
        )
      ).kind,
    ).toBe('file_too_large');
  });

  it('refuses a file over the size cap without reading it', async () => {
    const file = await make('big.apk');
    await truncate(file, MAX_BUILD_BYTES + 1);
    expect(
      (await kindOf(uploadBuild({ relayUrl: relay, token: TOKEN, file }))).kind,
    ).toBe('file_too_large');
    expect(seen).toHaveLength(0);
  });

  it('validates label, status, token and relay URL before any request', async () => {
    const file = await make('a.apk');
    const base = { relayUrl: relay, token: TOKEN, file };
    expect(
      (await kindOf(uploadBuild({ ...base, label: 'x'.repeat(101) }))).kind,
    ).toBe('invalid_input');
    expect((await kindOf(uploadBuild({ ...base, label: 'a\nb' }))).kind).toBe(
      'invalid_input',
    );
    expect(
      (await kindOf(uploadBuild({ ...base, status: 'Nope' as 'Done' }))).kind,
    ).toBe('invalid_input');
    expect((await kindOf(uploadBuild({ ...base, token: '' }))).kind).toBe(
      'invalid_input',
    );
    expect(
      (await kindOf(uploadBuild({ ...base, relayUrl: 'ws://u:p@host' }))).kind,
    ).toBe('invalid_input');
    expect(seen).toHaveLength(0);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [413, 'remote_rejected'],
    [415, 'remote_rejected'],
    [429, 'rate_limited'],
    [400, 'remote_rejected'],
    [500, 'server'],
  ])('maps status %i to %s and keeps the server text', async (status, kind) => {
    handler = (res) => {
      res.statusCode = status;
      res.end(JSON.stringify({ error: 'Insufficient scope' }));
    };
    const error = await kindOf(
      uploadBuild({ relayUrl: relay, token: TOKEN, file: await make('a.apk') }),
    );
    expect(error).toMatchObject({ kind, status });
    expect(error.message).toContain('Insufficient scope');
  });

  it('never leaks the token even when the server echoes it', async () => {
    handler = (res) => {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: `bad token ${TOKEN}` }));
    };
    const error = await kindOf(
      uploadBuild({ relayUrl: relay, token: TOKEN, file: await make('a.apk') }),
    );
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).toContain('***');
  });

  it('does not follow a redirect', async () => {
    handler = (res) => {
      res.statusCode = 302;
      res.setHeader('location', 'http://127.0.0.1:1/steal');
      res.end();
    };
    const error = await kindOf(
      uploadBuild({ relayUrl: relay, token: TOKEN, file: await make('a.apk') }),
    );
    expect(error.kind).toBe('redirect');
    expect(seen).toHaveLength(1);
  });

  it('rejects a 200 without a usable id', async () => {
    handler = (res) => res.end('{"ok":true}');
    expect(
      (
        await kindOf(
          uploadBuild({
            relayUrl: relay,
            token: TOKEN,
            file: await make('a.apk'),
          }),
        )
      ).kind,
    ).toBe('bad_response');
    handler = (res) => res.end('<html>');
    expect(
      (
        await kindOf(
          uploadBuild({
            relayUrl: relay,
            token: TOKEN,
            file: await make('b.apk'),
          }),
        )
      ).kind,
    ).toBe('bad_response');
  });

  it('reports an unreachable relay and a timeout without the token', async () => {
    const file = await make('a.apk');
    const down = await kindOf(
      uploadBuild({ relayUrl: 'ws://127.0.0.1:1', token: TOKEN, file }),
    );
    expect(down.kind).toBe('network');
    expect(down.message).not.toContain(TOKEN);
    handler = () => undefined;
    expect(
      (
        await kindOf(
          uploadBuild({ relayUrl: relay, token: TOKEN, file, timeoutMs: 100 }),
        )
      ).kind,
    ).toBe('timeout');
  });

  it('redacts the token from a thrown fetch error', async () => {
    const fetchImpl = (() =>
      Promise.reject(new Error(`boom ${TOKEN}`))) as typeof fetch;
    const error = await kindOf(
      uploadBuild({
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.apk'),
        fetchImpl,
      }),
    );
    expect(error.message).not.toContain(TOKEN);
  });
});
