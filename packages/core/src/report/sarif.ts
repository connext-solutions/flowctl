import type { ReplaySummary } from '../result.js';
import { findingOf, type FindingRule } from './describe.js';

const RULES: Record<FindingRule, string> = {
  'assertion-failed': 'An assertion of the flow did not hold',
  'step-failed': 'A step of the flow could not run',
  'run-error': 'The run could not finish, so it has no verdict',
};

/**
 * The summary as a SARIF 2.1.0 log: one result per failed or error run, none for a passed run.
 *
 * @remarks An `error` run is a result with level `error`, rule `flowctl/run-error` and `properties.status`
 *   `error`; SARIF's `kind` has no `error` value, so every result is kind `fail`. The location is the flow's
 *   logical name: the summary does not carry the flow file's path.
 * @see docs/adr/0047-replay-report-formats.md
 */
export function formatSarif(summary: ReplaySummary): string {
  const results = summary.results.flatMap((r) => {
    const finding = findingOf(r);
    if (finding === undefined) return [];
    return [
      {
        ruleId: `flowctl/${finding.rule}`,
        level: 'error',
        kind: 'fail',
        message: { text: finding.message },
        locations: [{ logicalLocations: [{ name: r.flow, kind: 'module' }] }],
        properties: {
          flow: r.flow,
          env: r.env,
          runId: r.runId,
          status: r.status,
          type: finding.type,
        },
      },
    ];
  });
  const log = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'flowctl',
            rules: Object.entries(RULES).map(([rule, text]) => ({
              id: `flowctl/${rule}`,
              shortDescription: { text },
            })),
          },
        },
        results,
      },
    ],
  };
  return `${JSON.stringify(log, null, 2)}\n`;
}
