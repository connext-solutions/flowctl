import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFlows, summarize, type RunOptions } from '../src/index.js';
import { flowsRoot } from './fake-child.js';
import { writeFakeTapflow } from './fake-tapflow.js';

const TOKEN = 'tflw_pat_supersecret';
const baseOptions: Omit<RunOptions, 'reportDir' | 'flowsRoot'> = {
  relayUrl: 'ws://relay.lan:8080',
  token: TOKEN,
  device: 'iPhone 15',
  buildId: 'bld_1',
  flows: ['flows/login.yaml', 'flows/pay.yaml'],
  junitPath: 'junit.xml',
  timeoutMs: 5000,
  env: { PATH: '/usr/bin' },
};

describe('runFlows with a fake tapflow executable', () => {
  let dir = '';
  let bin = '';
  const base = (): RunOptions => ({
    ...baseOptions,
    reportDir: join(dir, 'report'),
    flowsRoot,
  });
  const env = (mode: string): Record<string, string> => {
    writeFileSync(join(dir, 'mode'), mode);
    return { PATH: process.env.PATH ?? '' };
  };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tapflow-run-'));
    bin = await writeFakeTapflow(dir);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('runs end to end, passes the token by env and feeds summarize', async () => {
    const result = await runFlows({
      ...base(),
      tapflowBin: bin,
      env: env('junit:0'),
    });
    expect(result.outcome).toBe('passed');
    const record = JSON.parse(
      await readFile(join(dir, 'record.json'), 'utf8'),
    ) as { argv: string[]; token: string };
    expect(record.token).toBe(TOKEN);
    expect(record.argv.join(' ')).not.toContain(TOKEN);
    expect(record.argv.slice(0, 2)).toEqual(['flow', 'run']);
    expect(result.stdoutTail).not.toContain(TOKEN);
    const xml = await readFile(join(dir, 'junit.xml'), 'utf8');
    expect(summarize(result, xml)).toMatchObject({
      verdict: 'passed',
      counts: { passed: 1 },
    });
  });

  it('maps a product failure exit code', async () => {
    expect(
      (await runFlows({ ...base(), tapflowBin: bin, env: env('exit:1') }))
        .outcome,
    ).toBe('failed');
  });

  it('reports a missing binary as an error result', async () => {
    const result = await runFlows({
      ...base(),
      tapflowBin: join(dir, 'missing'),
      env: env('exit:0'),
    });
    expect(result.outcome).toBe('error');
    expect(result.hint).toMatch(/Install Tapflow/);
  });

  it('kills the whole process group on timeout, even a child that ignores SIGTERM', async () => {
    const result = await runFlows({
      ...base(),
      tapflowBin: bin,
      env: env('hang'),
      timeoutMs: 600,
      killGraceMs: 300,
    });
    expect(result).toMatchObject({ outcome: 'error', timedOut: true });
    const pid = Number(await readFile(join(dir, 'pid'), 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('reaps a grandchild that outlives a normal exit', async () => {
    const result = await runFlows({
      ...base(),
      tapflowBin: bin,
      env: env('leak'),
    });
    expect(result.outcome).toBe('passed');
    const pid = Number(await readFile(join(dir, 'pid'), 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('settles after the child exits even when a grandchild in another group keeps stdout open', async () => {
    const started = Date.now();
    const result = await runFlows({
      ...base(),
      tapflowBin: bin,
      env: env('hold'),
      killGraceMs: 300,
      timeoutMs: 20_000,
    });
    const pid = Number(await readFile(join(dir, 'pid'), 'utf8'));
    try {
      expect(result).toMatchObject({ outcome: 'passed', exitCode: 0 });
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });
});
