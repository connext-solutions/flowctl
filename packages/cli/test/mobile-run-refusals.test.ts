import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fakeTapflow,
  junit,
  mobileProject,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
let tmp: string;
beforeEach(async () => {
  relay = await startRelay();
  tmp = mkdtempSync(join(tmpdir(), 'flowctl-mobile-tmp-'));
});
afterEach(async () => {
  await relay.close();
  rmSync(tmp, { recursive: true, force: true });
});

const PASS = junit([['login'], ['pay']]);

describe('flowctl mobile run before anything starts', () => {
  const bad = async (argv: string[], says: string, opts = {}) => {
    const p = mobileProject(relay.url, opts);
    const fake = fakeTapflow({ junit: PASS });
    const r = await run(p, ['mobile', 'run', ...argv], {
      tapflowBin: fake.bin,
      tmpdir: tmp,
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain(says);
    expect(existsSync(join(fake.dir, 'record.json'))).toBe(false);
    expect(readdirSync(tmp)).toEqual([]);
    expect(relay.uploads).toHaveLength(0);
  };

  it('needs --build or --upload', () => bad([], '--build'));
  it('refuses --build with --upload', () =>
    bad(['--build', '5', '--upload'], 'cannot be used together'));
  it('refuses a bad --timeout', () =>
    bad(['--build', '5', '--timeout', '-5'], '--timeout'));
  it('says so when no flows are configured', () =>
    bad(['--build', '5'], 'no flows configured', {
      tapflow: { flows: undefined },
    }));
  it('names a glob that matches nothing', () =>
    bad(['--build', '5'], 'mobile/none/*.yaml', {
      tapflow: { flows: ['mobile/none/*.yaml'] },
    }));
  it('refuses an env the owner did not grant', () =>
    bad(['--build', '5', '--env', 'staging'], 'env_not_allowed'));
  it('refuses an unset token', async () => {
    const p = mobileProject(relay.url);
    const r = await run(p, ['mobile', 'run', '--build', '5'], {
      env: { TAPFLOW_TOKEN: undefined },
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain('TAPFLOW_TOKEN is not set');
  });
  it('refuses an invalid build id before spawning', () =>
    bad(['--build', 'bad id'], 'whole number'));
});
