import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  REPLAY_SUMMARY_SCHEMA_FILE,
  RESULT_SCHEMA_VERSION,
  RUN_RESULT_SCHEMA_FILE,
  replaySummaryJsonSchema,
  runResultJsonSchema,
} from '../src/index.js';
import type { ReplaySummary, RunResult } from '../src/index.js';
import { ReplaySummarySchema, RunResultSchema } from '../src/result-schema.js';

const read = (url: string): unknown =>
  JSON.parse(readFileSync(new URL(url, import.meta.url), 'utf8'));

const run: RunResult = {
  schemaVersion: RESULT_SCHEMA_VERSION,
  runId: 'r_abc123',
  flow: 'leave-approve',
  env: 'local',
  status: 'failed',
  failed: { assertion: { text: 'Đã duyệt' }, got: 'Chờ duyệt' },
  steps: 3,
  healed: [1],
  heals: [{ step: 1, from: 'role=button', to: 'testid=go', written: false }],
  teardownFailed: false,
  cleanup: {
    confirmed: 1,
    leftover: [{ entry: 'e', id: null, name: 'n', detail: 'timeout' }],
  },
  weakLocators: [],
  evidence: { dir: '/x', traces: [], network: [], console: [], trace: 'safe' },
  ms: 12,
  provenance: 'unclassified',
  provenanceNotes: [],
  system1: {
    decisions: 1,
    totalMs: 5,
    medianMs: 5,
    tokens: 'unknown',
    costUsd: 'unknown',
  },
};

/**
 * Golden: the generated schemas as of `schemaVersion` in the file. A field change makes this fail; the fix is a
 * conscious choice (docs/adr/0048-result-schema-version.md): an additive optional field keeps the version and
 * regenerates the golden, any other change raises `RESULT_SCHEMA_VERSION` and the golden's `schemaVersion` together.
 */
describe('result schema golden', () => {
  const golden = read('./__golden__/result-schema.json') as {
    schemaVersion: number;
    runResult: unknown;
    replaySummary: unknown;
  };

  it('keeps the version the golden was recorded with', () => {
    expect(RESULT_SCHEMA_VERSION).toBe(golden.schemaVersion);
  });

  it('generates the recorded RunResult schema', () => {
    expect(runResultJsonSchema()).toEqual(golden.runResult);
  });

  it('generates the recorded ReplaySummary schema', () => {
    expect(replaySummaryJsonSchema()).toEqual(golden.replaySummary);
  });
});

describe('published schema files', () => {
  it('are the generated schemas, written as `scripts/gen-json-schema.mjs` writes them', () => {
    const text = (url: string): string =>
      readFileSync(new URL(url, import.meta.url), 'utf8');
    expect(text(`../../../${RUN_RESULT_SCHEMA_FILE}`)).toBe(
      `${JSON.stringify(runResultJsonSchema(), null, 2)}\n`,
    );
    expect(text(`../../../${REPLAY_SUMMARY_SCHEMA_FILE}`)).toBe(
      `${JSON.stringify(replaySummaryJsonSchema(), null, 2)}\n`,
    );
  });
});

describe('schemas', () => {
  const validateRun = z.fromJSONSchema(runResultJsonSchema() as never);

  it('accept a full result and name the version', () => {
    expect(validateRun.safeParse(run).success).toBe(true);
    expect(runResultJsonSchema()).toMatchObject({
      properties: { schemaVersion: { const: RESULT_SCHEMA_VERSION } },
    });
  });

  it('reject a result without a version or with a wrong field type', () => {
    const { schemaVersion: _v, ...unversioned } = run;
    expect(validateRun.safeParse(unversioned).success).toBe(false);
    expect(validateRun.safeParse({ ...run, steps: '3' }).success).toBe(false);
  });

  it('accept a field a later release adds', () => {
    expect(validateRun.safeParse({ ...run, later: 1 }).success).toBe(true);
  });

  it('match the types of RunResult and ReplaySummary both ways', () => {
    expectTypeOf<z.infer<typeof RunResultSchema>>().toEqualTypeOf<RunResult>();
    expectTypeOf<
      z.infer<typeof ReplaySummarySchema>
    >().toEqualTypeOf<ReplaySummary>();
  });
});
