import { z } from 'zod';
import { AssertionSchema } from './flow/index.js';
import { PROVENANCE_STATES, type ErrorKind } from './foundation/index.js';

/**
 * The version of the `RunResult` and `ReplaySummary` JSON shapes (`run.json` and `flowctl replay --json`). It is raised
 * for a change a reader of the old shape cannot absorb (a field removed, renamed, retyped or given a new meaning); a
 * new optional field keeps it.
 *
 * @see docs/adr/0048-result-schema-version.md
 */
export const RESULT_SCHEMA_VERSION = 1;

/** Where the generated schemas are committed, relative to the repository root. */
export const RUN_RESULT_SCHEMA_FILE = 'docs/reference/run-result.schema.json';
export const REPLAY_SUMMARY_SCHEMA_FILE =
  'docs/reference/replay-summary.schema.json';

/** Every error kind; the `satisfies` clause and the type test in `result-schema.test.ts` keep it equal to `ErrorKind`. */
export const ERROR_KIND_LIST = [
  'app_unreachable',
  'profile_expired',
  'setup_failed',
  'flow_invalid',
  'system1_unreachable',
  'system1_not_allowed',
  'hooks_untrusted',
  'env_not_allowed',
  'env_not_trusted',
  'scope_violation',
  'destructive_blocked',
  'ledger_replay',
  'ledger_mismatch',
  'ledger_overflow',
  'ledger_exists',
  'budget_exceeded',
  'internal',
] as const satisfies readonly ErrorKind[];

const RUN_STATUSES = ['passed', 'failed', 'error'] as const;
const LEFTOVER_DETAILS = [
  'create_unconfirmed',
  'cleanup_failed',
  'verify_failed',
  'timeout',
  'entry_missing',
  'id_invalid',
  'unrecorded',
] as const;

const Index = z.number().int().min(0);
const Unknown = z.union([z.number(), z.literal('unknown')]);

const EvidenceShape = {
  dir: z.string(),
  traces: z.array(z.string()),
  screenshot: z.string().optional(),
  network: z.array(z.string()),
  console: z.array(z.string()),
  trace: z.enum(['safe', 'full']).optional(),
  videos: z.array(z.string()).optional(),
};

const LeftoverShape = {
  entry: z.string(),
  id: z.string().nullable(),
  name: z.string().nullable(),
  detail: z.enum(LEFTOVER_DETAILS),
};

const CleanupShape = {
  confirmed: Index,
  leftover: z.array(z.object(LeftoverShape)),
  tornTail: z.literal(true).optional(),
  staleLock: z.literal(true).optional(),
  writeFailed: z.string().optional(),
};

const StepFailureShape = {
  step: Index,
  kind: z.enum(['not_found', 'ambiguous', 'action_failed']),
  message: z.string(),
};

/**
 * The fields of a `RunResult`, in the order `run.json` has them. One definition serves the published schema, the
 * type check against `RunResult` and the reader of `run.json` (`reconcile/project/run-json.ts`).
 */
export const RUN_RESULT_SHAPE = {
  schemaVersion: z.literal(RESULT_SCHEMA_VERSION),
  runId: z.string(),
  flow: z.string(),
  env: z.string(),
  status: z.enum(RUN_STATUSES),
  failed: z
    .union([
      z.object(StepFailureShape),
      z.object({ assertion: AssertionSchema, got: z.string() }),
    ])
    .optional(),
  error: z
    .object({ kind: z.enum(ERROR_KIND_LIST), hint: z.string() })
    .optional(),
  steps: Index,
  healed: z.array(z.number().int()),
  heals: z
    .array(
      z.object({
        step: Index,
        from: z.string(),
        to: z.string(),
        written: z.boolean(),
      }),
    )
    .optional(),
  teardownFailed: z.boolean(),
  cleanup: z.object(CleanupShape).optional(),
  weakLocators: z.array(z.string()),
  evidence: z.object(EvidenceShape),
  ms: z.number(),
  provenance: z.enum(PROVENANCE_STATES),
  provenanceNotes: z.array(z.string()),
  system1: z
    .object({
      decisions: Index,
      totalMs: z.number(),
      medianMs: z.number(),
      tokens: Unknown,
      costUsd: Unknown,
    })
    .optional(),
};

export const RunResultSchema = z.object(RUN_RESULT_SHAPE);

const SUMMARY_SHAPE = {
  schemaVersion: z.literal(RESULT_SCHEMA_VERSION),
  results: z.array(RunResultSchema),
  flows: z.array(
    z.object({
      flow: z.string(),
      runs: Index,
      statuses: z.array(z.enum(RUN_STATUSES)),
      flaky: z.boolean(),
    }),
  ),
  passed: Index,
  failed: Index,
  flaky: Index,
  errors: Index,
};

export const ReplaySummarySchema = z.object(SUMMARY_SHAPE);

/**
 * Objects flowctl writes are open in the published schema: a later release may add an optional field without a new
 * `schemaVersion`. The assertions inside `failed.assertion` keep the flow format's strict shapes.
 */
const toJsonSchema = (schema: z.ZodType): Record<string, unknown> =>
  z.toJSONSchema(schema, {
    io: 'output',
    override: ({ jsonSchema, path }) => {
      if (
        jsonSchema.additionalProperties === false &&
        !path.includes('assertion')
      )
        jsonSchema.additionalProperties = {};
    },
  });

/** The JSON Schema (draft 2020-12) of `run.json` and of each entry of `flowctl replay --json`'s `results`. */
export function runResultJsonSchema(): Record<string, unknown> {
  return toJsonSchema(RunResultSchema);
}

/** The JSON Schema (draft 2020-12) of the whole `flowctl replay --json` document. */
export function replaySummaryJsonSchema(): Record<string, unknown> {
  return toJsonSchema(ReplaySummarySchema);
}
