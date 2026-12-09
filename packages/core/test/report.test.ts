import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import {
  formatReport,
  reportPath,
  writeReport,
  type ReportFormat,
} from '../src/report/index.js';
import type { ReplaySummary, RunResult } from '../src/result.js';

function run(over: Partial<RunResult>): RunResult {
  return {
    schemaVersion: 1,
    runId: 'r1',
    flow: 'leave-approve',
    env: 'local',
    status: 'passed',
    steps: 3,
    healed: [],
    teardownFailed: false,
    weakLocators: [],
    evidence: { dir: '/runs/r1', traces: [], network: [], console: [] },
    ms: 1500,
    provenance: 'verified',
    provenanceNotes: [],
    ...over,
  };
}

function summary(results: RunResult[]): ReplaySummary {
  return {
    schemaVersion: 1,
    results,
    flows: [],
    passed: results.filter((r) => r.status === 'passed').length,
    failed: results.filter((r) => r.status === 'failed').length,
    flaky: 0,
    errors: results.filter((r) => r.status === 'error').length,
  };
}

const MIXED = summary([
  run({}),
  run({
    runId: 'r2',
    flow: 'leave-reject',
    status: 'failed',
    failed: { assertion: { text: 'Approved' }, got: 'Pending <b>&</b>' },
  }),
  run({
    runId: 'r3',
    flow: 'leave-step',
    status: 'failed',
    failed: { step: 2, kind: 'not_found', message: 'no button "Save"' },
  }),
  run({
    runId: 'r4',
    flow: 'leave-broken',
    status: 'error',
    error: { kind: 'flow_invalid', hint: 'bad yaml at line 3' },
  }),
]);

describe('formatReport sarif', () => {
  const doc = JSON.parse(formatReport('sarif', MIXED)) as {
    version: string;
    runs: {
      tool: { driver: { name: string; rules: { id: string }[] } };
      results: {
        ruleId: string;
        level: string;
        message: { text: string };
        locations: { logicalLocations: { name: string }[] }[];
        properties: Record<string, string>;
      }[];
    }[];
  };
  const results = doc.runs[0]?.results ?? [];

  it('is SARIF 2.1.0 with one result per failed or error run and none for passed', () => {
    expect(doc.version).toBe('2.1.0');
    expect(doc.runs[0]?.tool.driver.name).toBe('flowctl');
    expect(results.map((r) => r.ruleId)).toEqual([
      'flowctl/assertion-failed',
      'flowctl/step-failed',
      'flowctl/run-error',
    ]);
    const ids = doc.runs[0]?.tool.driver.rules.map((r) => r.id);
    for (const r of results) expect(ids).toContain(r.ruleId);
  });

  it('names the flow, the assertion and what was got', () => {
    const m = results[0]?.message.text ?? '';
    expect(m).toContain('leave-reject');
    expect(m).toContain('{"text":"Approved"}');
    expect(m).toContain('got: Pending <b>&</b>');
    expect(results[0]?.locations[0]?.logicalLocations[0]?.name).toBe(
      'leave-reject',
    );
  });

  it('carries the error kind and hint, and a failed step its kind and message', () => {
    expect(results[1]?.message.text).toContain('step 2 not_found');
    expect(results[2]?.message.text).toContain('flow_invalid');
    expect(results[2]?.message.text).toContain('bad yaml at line 3');
    expect(results[2]?.properties.status).toBe('error');
  });

  it('is valid JSON for an empty summary', () => {
    const empty = JSON.parse(formatReport('sarif', summary([]))) as {
      runs: { results: unknown[] }[];
    };
    expect(empty.runs[0]?.results).toEqual([]);
  });
});

describe('formatReport junit', () => {
  const xml = formatReport('junit', MIXED);

  it('has a testcase per run, a failure per failed run and an error per error run', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml.match(/<testcase /g)).toHaveLength(4);
    expect(xml.match(/<failure /g)).toHaveLength(2);
    expect(xml.match(/<error /g)).toHaveLength(1);
    expect(xml).toContain(
      '<testsuites name="flowctl" tests="4" failures="2" errors="1"',
    );
    expect(xml).toContain(
      '<error message="error flow_invalid: bad yaml at line 3" type="flow_invalid">',
    );
  });

  it('passes a run as a bare testcase with its time in seconds', () => {
    expect(xml).toContain(
      '<testcase name="leave-approve [local]" classname="leave-approve" time="1.5"/>',
    );
  });

  it('escapes markup and replaces characters XML cannot hold', () => {
    expect(xml).toContain('Pending &lt;b&gt;&amp;&lt;/b&gt;');
    const odd = formatReport(
      'junit',
      summary([
        run({
          status: 'failed',
          failed: { assertion: { url: '/' }, got: 'a\u0001b\u{1F600}"q"' },
        }),
      ]),
    );
    expect(odd).not.toContain('\u0001');
    expect(odd).toContain('a\\u{0001}b\u{1F600}&quot;q&quot;');
  });
});

describe('report file', () => {
  function project() {
    const root = mkdtempSync(join(tmpdir(), 'flowctl-report-'));
    const cfg = parseConfig(
      {
        defaultEnv: 'local',
        envs: { local: { baseUrl: 'http://127.0.0.1:9', loginUrl: '/login' } },
        profiles: { employee: {} },
      },
      root,
    );
    mkdirSync(cfg.flowsPath, { recursive: true });
    return { root, cfg };
  }

  it.each([
    ['sarif', 'out/flowctl.sarif'],
    ['sarif', 'flowctl.sarif.json'],
    ['junit', 'reports/junit.xml'],
  ] as [ReportFormat, string][])(
    'writes %s to %s inside cwd',
    (format, file) => {
      const { root, cfg } = project();
      const path = writeReport(cfg, format, MIXED, file, root);
      expect(path).toBe(join(realpathSync(root), file));
      expect(readFileSync(path, 'utf8')).toBe(formatReport(format, MIXED));
    },
  );

  it('refuses a path outside cwd and the flows directory, and a wrong extension', () => {
    const { root, cfg } = project();
    expect(() => reportPath(cfg, 'sarif', '../escape.sarif', root)).toThrow(
      /not inside/,
    );
    expect(() => reportPath(cfg, 'sarif', '/tmp/x.sarif', root)).toThrow(
      /not inside/,
    );
    expect(() => reportPath(cfg, 'sarif', 'package.json', root)).toThrow(
      /\.sarif/,
    );
    expect(() => reportPath(cfg, 'junit', 'r.json', root)).toThrow(/\.xml/);
  });

  it('refuses sessions, a symlink, and a file that is not an earlier report', () => {
    const { root, cfg } = project();
    expect(() =>
      reportPath(cfg, 'sarif', join(cfg.flowsPath, '.auth/x.sarif'), root),
    ).toThrow(/--report-file may not write/);
    writeFileSync(join(root, 'other.xml'), '<pom/>');
    expect(() => reportPath(cfg, 'junit', 'other.xml', root)).toThrow(
      /not a flowctl report/,
    );
    symlinkSync(join(root, 'other.xml'), join(root, 'link.xml'));
    expect(() => reportPath(cfg, 'junit', 'link.xml', root)).toThrow(/symlink/);
    expect(existsSync(join(root, 'escape.sarif'))).toBe(false);
  });

  it('replaces an earlier report', () => {
    const { root, cfg } = project();
    writeReport(cfg, 'junit', MIXED, 'r.xml', root);
    writeReport(cfg, 'junit', summary([]), 'r.xml', root);
    expect(readFileSync(join(root, 'r.xml'), 'utf8')).toContain('tests="0"');
  });
});
