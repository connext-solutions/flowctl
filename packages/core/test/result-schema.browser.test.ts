import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { findFlows } from '../src/flow/index.js';
import {
  RESULT_SCHEMA_VERSION,
  replaySummaryJsonSchema,
  runResultJsonSchema,
} from '../src/index.js';
import { replayMany } from '../src/replay.js';
import { startFixture, type Fixture } from '@flowctl/fixture-app';
import {
  PROFILES,
  copyFlows,
  fixtureConfig,
  seedProfiles,
  writeFlow,
} from './helpers.js';

let fixture: Fixture;

beforeAll(async () => {
  fixture = await startFixture();
});
afterAll(async () => {
  await fixture.close();
});

const validateRun = z.fromJSONSchema(runResultJsonSchema() as never);
const validateSummary = z.fromJSONSchema(replaySummaryJsonSchema() as never);

describe('replay output against the published schema', () => {
  it('validates every result of the fixture flows, two failed runs, in the summary and in run.json', async () => {
    const cfg = fixtureConfig(fixture.url, {
      assertTimeout: 1500,
      stepTimeout: 1500,
    });
    await seedProfiles(cfg, fixture.url);
    copyFlows(cfg);
    writeFlow(cfg, {
      name: 'wrong-text',
      goal: 'g',
      profile: 'employee',
      start: '/requests',
      steps: [{ click: { role: 'button', name: 'Gửi' } }],
      assertions: [{ text: 'this text is never on the page' }],
    });
    writeFlow(cfg, {
      name: 'missing-control',
      goal: 'g',
      profile: 'employee',
      start: '/requests',
      steps: [{ click: { role: 'button', name: 'no such button' } }],
      assertions: [{ text: 'x' }],
    });
    const flows = findFlows(cfg.flowsPath, PROFILES, {});
    const summary = await replayMany(cfg, flows, {});

    const statuses = new Set(summary.results.map((r) => r.status));
    expect(statuses).toContain('passed');
    expect(statuses).toContain('failed');
    expect(summary.schemaVersion).toBe(RESULT_SCHEMA_VERSION);
    const parsedSummary = JSON.parse(JSON.stringify(summary));
    expect(
      validateSummary.safeParse(parsedSummary).error?.issues,
    ).toBeUndefined();
    for (const r of summary.results) {
      expect(validateRun.safeParse(r).error?.issues).toBeUndefined();
      const onDisk = JSON.parse(
        readFileSync(join(r.evidence.dir, 'run.json'), 'utf8'),
      );
      expect(onDisk.schemaVersion).toBe(RESULT_SCHEMA_VERSION);
      expect(validateRun.safeParse(onDisk).error?.issues).toBeUndefined();
    }
  });
});
