import { describe, expect, it } from 'vitest';
import { buildArgs, childEnv, outcomeOfExit } from '../src/index.js';
import { base, TOKEN } from './fake-child.js';

describe('outcomeOfExit', () => {
  it.each([
    [0, 'passed'],
    [1, 'failed'],
    [2, 'error'],
    [130, 'cancelled'],
    [143, 'cancelled'],
    [3, 'error'],
    [127, 'error'],
    [null, 'error'],
  ])('maps %s to %s', (code, outcome) =>
    expect(outcomeOfExit(code)).toBe(outcome),
  );
});

describe('childEnv', () => {
  it('keeps only allowlisted names and lets extra win', () => {
    const env = childEnv(
      {
        PATH: '/bin',
        HOME: '/h',
        AWS_SECRET_ACCESS_KEY: 'x',
        GITHUB_TOKEN: 'y',
        TZ: undefined,
      },
      { TAPFLOW_TOKEN: 't' },
    );
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', TAPFLOW_TOKEN: 't' });
    expect(childEnv({ PATH: '/a' }, { PATH: '/b' }).PATH).toBe('/b');
  });
});

describe('buildArgs', () => {
  it('builds the flow run command with the ws relay and no token', () => {
    const args = buildArgs(
      { ...base, artifactsDir: '.tapflow/art', record: false },
      'ws://relay.lan:8080',
    );
    expect(args).toEqual([
      'flow',
      'run',
      '--relay=ws://relay.lan:8080',
      '--device=iPhone 15',
      '--build=bld_1',
      `--junit=${base.junitPath}`,
      '--artifacts=.tapflow/art',
      '--no-record',
      'flows/login.yaml',
      'flows/pay.yaml',
    ]);
    expect(args.join(' ')).not.toContain(TOKEN);
  });

  it('has no bare -- and ends with the flows as plain positionals', () => {
    const args = buildArgs(base, 'ws://relay.lan:8080');
    expect(args).not.toContain('--');
    expect(args.slice(-base.flows.length)).toEqual(base.flows);
    for (const flow of args.slice(-base.flows.length))
      expect(flow.startsWith('-')).toBe(false);
  });
});
