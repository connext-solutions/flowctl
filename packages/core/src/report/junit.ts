import type { ReplaySummary, RunResult } from '../result.js';
import { findingOf } from './describe.js';

/** Characters XML 1.0 cannot hold: C0 controls but tab, newline and return, `U+FFFE`, `U+FFFF`, lone surrogates. */
const INVALID_XML =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\p{Surrogate}]/gu;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/** `text` safe as XML text or attribute value; a character XML cannot hold is written `\u{XXXX}`. */
export function xmlText(text: string): string {
  return text
    .replace(
      INVALID_XML,
      (c) =>
        `\\u{${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}}`,
    )
    .replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

const seconds = (ms: number): string => String(ms / 1000);

function testcase(r: RunResult): string {
  const open = `<testcase name="${xmlText(`${r.flow} [${r.env}]`)}" classname="${xmlText(r.flow)}" time="${seconds(r.ms)}"`;
  const finding = findingOf(r);
  if (finding === undefined) return `    ${open}/>`;
  const tag = r.status === 'error' ? 'error' : 'failure';
  const message = xmlText(finding.detail);
  return [
    `    ${open}>`,
    `      <${tag} message="${message}" type="${xmlText(finding.type)}">${xmlText(finding.message)}</${tag}>`,
    '    </testcase>',
  ].join('\n');
}

/**
 * The summary as JUnit XML: a `testsuite` per flow, a `testcase` per run (`--repeat` makes several), a `failure`
 * for a failed assertion or step and an `error` for a run that ended in error.
 *
 * @see docs/adr/0047-replay-report-formats.md
 */
export function formatJunit(summary: ReplaySummary): string {
  const byFlow = new Map<string, RunResult[]>();
  for (const r of summary.results)
    byFlow.set(r.flow, [...(byFlow.get(r.flow) ?? []), r]);
  const count = (rs: RunResult[], status: RunResult['status']): number =>
    rs.filter((r) => r.status === status).length;
  const suites = [...byFlow].map(([flow, rs]) =>
    [
      `  <testsuite name="${xmlText(flow)}" tests="${rs.length}" failures="${count(rs, 'failed')}" errors="${count(rs, 'error')}" time="${seconds(rs.reduce((t, r) => t + r.ms, 0))}">`,
      ...rs.map(testcase),
      '  </testsuite>',
    ].join('\n'),
  );
  const all = summary.results;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="flowctl" tests="${all.length}" failures="${count(all, 'failed')}" errors="${count(all, 'error')}" time="${seconds(all.reduce((t, r) => t + r.ms, 0))}">`,
    ...suites,
    '</testsuites>',
    '',
  ].join('\n');
}
