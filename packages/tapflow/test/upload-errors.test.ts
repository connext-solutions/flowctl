import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { TapflowUploadError, uploadBuild } from '../src/index.js';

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

describe('uploadBuild failures', () => {
  it('reports an unreachable relay and a timeout without the token', async () => {
    const file = await make('a.apk');
    const down = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: 'ws://127.0.0.1:1',
        token: TOKEN,
        file,
      }),
    );
    expect(down.kind).toBe('network');
    expect(down.message).not.toContain(TOKEN);
    handler = () => undefined;
    expect(
      (
        await kindOf(
          uploadBuild({
            buildRoot: dir,
            relayUrl: relay,
            token: TOKEN,
            file,
            timeoutMs: 100,
          }),
        )
      ).kind,
    ).toBe('timeout');
  });

  it('redacts the token from a thrown fetch error', async () => {
    const fetchImpl = (() =>
      Promise.reject(new Error(`boom ${TOKEN}`))) as typeof fetch;
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.apk'),
        fetchImpl,
      }),
    );
    expect(error.message).not.toContain(TOKEN);
  });

  it('wraps a failure while reading the answer body', async () => {
    const body = new ReadableStream({
      pull() {
        throw new Error(`reset ${TOKEN}`);
      },
    });
    const fetchImpl = (() =>
      Promise.resolve(new Response(body, { status: 200 }))) as typeof fetch;
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.apk'),
        fetchImpl,
      }),
    );
    expect(error.kind).toBe('network');
    expect(error.message).not.toContain(TOKEN);
  });

  it('reports a stalled answer body as a timeout', async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal?.addEventListener('abort', () =>
                controller.error(new Error('aborted')),
              );
            },
          }),
          { status: 200 },
        ),
      )) as unknown as typeof fetch;
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.apk'),
        fetchImpl,
        timeoutMs: 80,
      }),
    );
    expect(error.kind).toBe('timeout');
  });

  it('strips ANSI and control characters from the relay error text', async () => {
    handler = (res) => {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: '\u001b[31mred\u001b[0m\u0007 bell' }));
    };
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.apk'),
      }),
    );
    expect(error.message).toContain('(red bell)');
  });

  it.each([
    ['{"id":1e400}', 'infinite number'],
    ['{"id":"\\u001b[31mx"}', 'ANSI'],
    ['{"id":"-x"}', 'leading dash'],
    ['{"id":{"a":1}}', 'object'],
    ['{"id":12345678901234567890}', 'unsafe integer'],
  ])('rejects the build id %s (%s)', async (body) => {
    handler = (res) => res.end(body);
    const error = await kindOf(
      uploadBuild({
        buildRoot: dir,
        relayUrl: relay,
        token: TOKEN,
        file: await make('a.apk'),
      }),
    );
    expect(error.kind).toBe('bad_response');
  });
});
