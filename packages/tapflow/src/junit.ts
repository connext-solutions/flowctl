import {
  bad,
  MAX_JUNIT_BYTES,
  type FlowResult,
  type FlowStatus,
  type JunitReport,
} from './junit-types.js';
import { cleanText } from './clean-text.js';
import {
  clean,
  decode,
  exactClassname,
  readAttrs,
  readTag,
  toCount,
} from './junit-scan.js';

/** A testcase name is compared as written: one that cleaning or trimming would change is refused. */
function exactName(raw: string): string {
  if (
    raw === '' ||
    cleanText(raw, { keepJoiners: true }) !== raw ||
    raw.trim() !== raw
  )
    bad(
      'malformed',
      'A testcase name is empty, or has surrounding white space, control or invisible characters.',
    );
  return raw;
}

const MAX_CHILD_TEXT = 2000;
const MAX_DEPTH = 32;
const CHILD_STATUS = new Map<string, FlowStatus>([
  ['failure', 'failed'],
  ['error', 'error'],
  ['skipped', 'skipped'],
]);
const RANK: Record<FlowStatus, number> = {
  passed: 0,
  skipped: 1,
  failed: 2,
  error: 3,
};

type Suite = { declared: number | undefined; total: number };
type Open = {
  name: string;
  classname?: string;
  status: FlowStatus;
  message: string;
  durationMs?: number;
};
type Child = { status: FlowStatus; message: string; text: string };

/**
 * Reads the flows of a JUnit XML report and the problems it states outside any flow.
 *
 * @remarks A small strict reader, not an XML parser. It makes one pass; every construct (tag, comment, CDATA,
 * processing instruction) finds its terminator with a single `indexOf` from the current position, a tag is
 * limited to 8 KB and 64 attributes, and no regular expression runs over the document, so the work is
 * linear in the input (cap 512 KB). A DOCTYPE or entity declaration outside a comment or CDATA is refused:
 * nothing is expanded, so no XXE and no billion laughs; only the five predefined and numeric references are
 * decoded. Messages are cleaned (`cleanText`) and cut to 500 characters. A testcase name is never normalised (a `classname` follows the same rule, up to 4096 characters, and may be absent): one that is empty, has surrounding white space, or holds a control, bidi or zero-width character (entities included) makes the report `malformed`, so it cannot be folded into the name of another flow. U+200C and U+200D are allowed: they spell real text (emoji sequences, Persian, Hindi, Malayalam). Namespace prefixes are
 * ignored (`x:failure` is a failure).
 *
 * What the report may claim is checked so a tolerant reader cannot hide a failure: `tests`, `failures`,
 * `errors` and `skipped` must be plain integers; a repeated attribute or an upper-case spelling of a known one
 * is `malformed`; a `testcase` outside a `testsuite` is `malformed`; a suite (the root `testsuites` too)
 * whose `tests` is higher than the testcases inside it is `inconsistent` (a flow went missing), a lower
 * number is accepted (retries). `suiteFailures` counts `failure`/`error` elements outside a testcase and
 * `failures`/`errors` attributes above zero, which are never lowered by the testcases.
 * The result is NOT masked or neutralised: names and messages come straight from the report. Do not print
 * them; use `summarize`, which does both.
 * @throws {JunitParseError} `too_large`, `doctype`, `malformed`, `inconsistent` or `no_testcases`.
 */
export function parseJunitReport(xml: string): JunitReport {
  if (Buffer.byteLength(xml, 'utf8') > MAX_JUNIT_BYTES)
    bad(
      'too_large',
      `The JUnit report is larger than ${MAX_JUNIT_BYTES} bytes.`,
    );
  const flows: FlowResult[] = [];
  const suites: Suite[] = [];
  let suiteFailures = 0;
  let open: Open | undefined;
  let child: Child | undefined;
  let pos = 0;
  let textFrom = 0;
  const finish = (): void => {
    if (open === undefined) return;
    const { name, classname, status, message, durationMs } = open;
    flows.push({
      name,
      ...(classname === undefined ? {} : { classname }),
      status,
      ...(message === '' ? {} : { message }),
      ...(durationMs === undefined ? {} : { durationMs }),
    });
    open = undefined;
  };
  const settle = (): void => {
    if (child === undefined) return;
    if (child.message === '')
      child.message = clean(
        child.text.split('\n').find((line) => line.trim() !== '') ?? '',
      );
    if (open === undefined) suiteFailures += child.status === 'skipped' ? 0 : 1;
    else if (RANK[child.status] >= RANK[open.status]) {
      open.status = child.status;
      open.message = child.message;
    }
    child = undefined;
  };
  const closeSuite = (): void => {
    const suite = suites.pop();
    if (
      suite !== undefined &&
      suite.declared !== undefined &&
      suite.declared > suite.total
    )
      bad(
        'inconsistent',
        `A testsuite declares ${suite.declared} tests but holds ${suite.total}.`,
      );
  };
  const addText = (from: number, to: number): void => {
    if (child === undefined || child.text.length >= MAX_CHILD_TEXT) return;
    child.text += decode(xml.slice(from, Math.min(to, from + MAX_CHILD_TEXT)));
  };
  for (;;) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) break;
    addText(textFrom, lt);
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) bad('malformed', 'A comment is not closed.');
      if (
        xml.startsWith('>', lt + 4) ||
        xml.startsWith('->', lt + 4) ||
        xml.slice(lt + 4, end).includes('--') ||
        (end > lt + 4 && xml[end - 1] === '-')
      )
        bad('malformed', 'A comment is not well formed.');
      pos = textFrom = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) bad('malformed', 'A CDATA section is not closed.');
      if (child !== undefined && child.text.length < MAX_CHILD_TEXT)
        child.text += xml.slice(lt + 9, Math.min(end, lt + 9 + MAX_CHILD_TEXT));
      pos = textFrom = end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1)
        bad('malformed', 'A processing instruction is not closed.');
      pos = textFrom = end + 2;
    } else if (xml.startsWith('<!', lt)) {
      const head = xml.slice(lt, lt + 9).toLowerCase();
      if (head.startsWith('<!doctype') || head.startsWith('<!entity'))
        bad(
          'doctype',
          'The JUnit report declares a DOCTYPE or an entity; it is refused.',
        );
      bad('malformed', 'Unsupported markup declaration.');
    } else {
      const tag = readTag(xml, lt);
      pos = textFrom = tag.end;
      if (tag.name === 'testsuite' || tag.name === 'testsuites') {
        if (tag.closing) {
          closeSuite();
          continue;
        }
        const a = readAttrs(tag.attrs);
        const failures = toCount(a.get('failures')) ?? 0;
        const errors = toCount(a.get('errors')) ?? 0;
        toCount(a.get('skipped'));
        if (failures > 0 || errors > 0) suiteFailures += 1;
        if (suites.length >= MAX_DEPTH)
          bad('malformed', `Testsuites are nested deeper than ${MAX_DEPTH}.`);
        suites.push({ declared: toCount(a.get('tests')), total: 0 });
        if (tag.selfClose) closeSuite();
      } else if (tag.name === 'testcase') {
        if (tag.closing) {
          settle();
          finish();
          continue;
        }
        if (open !== undefined)
          bad('malformed', 'A testcase is not closed before the next one.');
        if (suites.length === 0)
          bad('malformed', 'A testcase is outside any testsuite.');
        const a = readAttrs(tag.attrs);
        const time = Number.parseFloat(a.get('time') ?? '');
        for (const suite of suites) suite.total += 1;
        const classname = exactClassname(a.get('classname'));
        open = {
          name: exactName(a.get('name') ?? a.get('classname') ?? ''),
          ...(classname === undefined ? {} : { classname }),
          status: 'passed',
          message: '',
          ...(Number.isFinite(time) && time >= 0
            ? { durationMs: Math.round(time * 1000) }
            : {}),
        };
        if (tag.selfClose) finish();
      } else {
        const status = CHILD_STATUS.get(tag.name);
        if (status === undefined) continue;
        settle();
        if (tag.closing) continue;
        const a = readAttrs(tag.attrs);
        child = {
          status,
          message: clean(a.get('message') ?? a.get('type') ?? ''),
          text: '',
        };
        if (tag.selfClose) settle();
      }
    }
  }
  if (open !== undefined) bad('malformed', 'The last testcase is not closed.');
  if (suites.length > 0) bad('malformed', 'A testsuite is not closed.');
  if (child !== undefined)
    bad('malformed', 'A failure, error or skipped element is not closed.');
  if (flows.length === 0)
    bad('no_testcases', 'The JUnit report has no testcase.');
  return { flows, suiteFailures };
}

/**
 * Reads the per-flow results out of a JUnit XML report.
 *
 * @remarks Flows only; it does not see failures stated outside a testcase. Use {@link parseJunitReport} for a
 * verdict.
 * @throws {JunitParseError} As {@link parseJunitReport}.
 */
export function parseJunit(xml: string): FlowResult[] {
  return parseJunitReport(xml).flows;
}
