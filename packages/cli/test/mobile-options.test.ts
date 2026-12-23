import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mobileProject,
  type Relay,
  run,
  startRelay,
} from './mobile-helpers.js';

let relay: Relay;
beforeEach(async () => {
  relay = await startRelay();
});
afterEach(async () => {
  await relay.close();
});

describe('options that belong to mobile are refused by the commands that return before the precheck', () => {
  it.each([
    [['init', '--timeout', '5'], '--timeout'],
    [['init', '--upload'], '--upload'],
    [['trust', 'verify-bundle', 'some-dir', '--build', '5'], '--build'],
    [['trust', 'verify-bundle', 'some-dir', '--no-record'], '--no-record'],
  ])('%j is a usage error naming the option', async (argv, says) => {
    const r = await run(mobileProject(relay.url), argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain(`${says} is not an option of`);
  });
});

describe('--label and --status belong to --upload', () => {
  it.each([
    [['--label', 'ci'], '--label'],
    [['--status', 'Done'], '--status'],
  ])('mobile run --build 5 %j is a usage error', async (extra, says) => {
    const r = await run(mobileProject(relay.url), [
      'mobile',
      'run',
      '--build',
      '5',
      ...extra,
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toContain(says);
    expect(r.err).toContain('only apply with --upload');
    expect(relay.hits.count).toBe(0);
  });
});
