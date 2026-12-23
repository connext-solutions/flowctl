import { afterEach, describe, expect, it } from 'vitest';
import {
  mobileProject,
  type Relay,
  run,
  startRelay,
  TOKEN,
} from './mobile-helpers.js';

let relay: Relay;
afterEach(async () => {
  await relay.close();
});

describe('flowctl mobile upload', () => {
  it('uploads the build, prints only its id and never the token', async () => {
    relay = await startRelay();
    const p = mobileProject(relay.url);
    const r = await run(p, [
      'mobile',
      'upload',
      '--label',
      'nightly smoke',
      '--status',
      'In Progress',
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toBe('build: 4711\n');
    expect(r.err).not.toContain(TOKEN);
    expect(relay.uploads).toHaveLength(1);
    expect(relay.uploads[0]?.method).toBe('POST');
    expect(relay.uploads[0]?.url).toBe('/api/v1/builds');
    expect(relay.uploads[0]?.contentType).toMatch(
      /^multipart\/form-data; boundary=/,
    );
    expect(relay.uploads[0]?.body).toContain('name="file"');
    expect(relay.uploads[0]?.auth).toBe(`Bearer ${TOKEN}`);
    expect(relay.uploads[0]?.body).toContain('nightly smoke');
    expect(relay.uploads[0]?.body).toContain('In Progress');
    expect(relay.uploads[0]?.body).toContain('PK-not-really-a-zip');
    expect(relay.uploads[0]?.body).not.toContain(TOKEN);
  });

  it('refuses a build id that is not a whole number', async () => {
    relay = await startRelay({ status: 201, body: '{"id":"bld_abc"}' });
    const r = await run(mobileProject(relay.url), ['mobile', 'upload']);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain('not a whole number');
  });

  it('turns a relay refusal into exit 2 and masks a token the relay echoes', async () => {
    relay = await startRelay({
      status: 401,
      body: `{"error":"bad token ${TOKEN}"}`,
    });
    const r = await run(mobileProject(relay.url), ['mobile', 'upload']);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain('upload failed');
    expect(r.err).not.toContain(TOKEN);
  });

  it('fails with exit 2 and no request when the token variable is unset', async () => {
    relay = await startRelay();
    const r = await run(mobileProject(relay.url), ['mobile', 'upload'], {
      env: { TAPFLOW_TOKEN: undefined },
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain('TAPFLOW_TOKEN is not set');
    expect(relay.uploads).toHaveLength(0);
  });

  it('says why a token is unusable without printing its value', async () => {
    relay = await startRelay();
    const bad = 'tflw has spaces in the token value';
    const r = await run(mobileProject(relay.url), ['mobile', 'upload'], {
      env: { TAPFLOW_TOKEN: bad },
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain('contains whitespace');
    expect(r.err + r.out).not.toContain('has spaces');
    expect(relay.uploads).toHaveLength(0);
  });

  it('refuses an env the owner did not grant', async () => {
    relay = await startRelay();
    const p = mobileProject(relay.url);
    const r = await run(p, ['mobile', 'upload', '--env', 'staging']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('env_not_allowed');
    expect(relay.uploads).toHaveLength(0);
  });

  it('refuses when the owner granted no relay at all', async () => {
    relay = await startRelay();
    const p = mobileProject(relay.url, { grant: false });
    const r = await run(p, ['mobile', 'upload']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('flowctl trust add tapflow');
    expect(relay.uploads).toHaveLength(0);
  });

  it('refuses a relay the repo picked that the owner did not grant', async () => {
    relay = await startRelay();
    const p = mobileProject(relay.url, {
      tapflow: { relayUrl: 'http://192.168.9.9:4000' },
    });
    const r = await run(p, ['mobile', 'upload']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('not allowed on this machine');
    expect(relay.uploads).toHaveLength(0);
  });

  it('says so when the config has no tapflow block', async () => {
    relay = await startRelay();
    const r = await run(mobileProject(relay.url, { tapflow: null }), [
      'mobile',
      'upload',
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('no tapflow block');
  });

  it('says so when tapflow.build is not set', async () => {
    relay = await startRelay();
    const p = mobileProject(relay.url, { tapflow: { build: undefined } });
    const r = await run(p, ['mobile', 'upload']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('tapflow.build is not set');
  });

  it.each([
    [['--timeout', '0'], '--timeout'],
    [['--timeout', '1.5'], '--timeout'],
    [['--timeout', '90000'], '--timeout'],
    [['--status', 'Finished'], '--status'],
  ])(
    '%j is a usage error before the trust store is read',
    async (opts, says) => {
      relay = await startRelay();
      const p = mobileProject(relay.url);
      const r = await run(p, ['mobile', 'upload', ...opts]);
      expect(r.code).toBe(2);
      expect(r.err).toContain(says);
      expect(relay.uploads).toHaveLength(0);
    },
  );
});
