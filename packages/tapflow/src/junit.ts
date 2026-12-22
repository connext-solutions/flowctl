import {
  bad,
  MAX_JUNIT_BYTES,
  type FlowResult,
  type FlowStatus,
  type JunitReport,
} from './junit-types.js';
import { stripControl } from './relay.js';

const MAX_TEXT = 500;
const MAX_CHILD_TEXT = 2000;

const ATTR = /([A-Za-z_][\w:.-]*)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/g;
const NAME = /^(\/?)([A-Za-z_][\w:.-]*)/;
const ENTITY = /&(?:(lt|gt|amp|quot|apos)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/g;
const NAMED = new Map([
  ['lt', '<'],
  ['gt', '>'],
  ['amp', '&'],
  ['quot', '"'],
  ['apos', "'"],
]);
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

function decode(text: string): string {
  return text.replace(
    ENTITY,
    (whole, named?: string, dec?: string, hex?: string) => {
      if (named !== undefined) return NAMED.get(named) ?? whole;
      const code = Number.parseInt(
        dec ?? hex ?? '',
        dec === undefined ? 16 : 10,
      );
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '';
    },
  );
}

function clean(text: string): string {
  const plain = stripControl(text).trim();
  return plain.length > MAX_TEXT ? `${plain.slice(0, MAX_TEXT)}...` : plain;
}

function attrsOf(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of source.matchAll(ATTR))
    found.set(m[1] ?? '', decode(m[2] ?? m[3] ?? ''));
  return found;
}

type Tag = {
  end: number;
  closing: boolean;
  name: string;
  attrs: string;
  selfClose: boolean;
};
type Suite = { declared: number | undefined; direct: number; nested: boolean };
type Open = {
  name: string;
  status: FlowStatus;
  message: string;
  durationMs?: number;
};
type Child = { status: FlowStatus; message: string; text: string };

/**
 * Finds the end of the tag that starts at `start`, honouring quoted attribute values.
 *
 * @remarks Every step either advances or fails, and a missing terminator fails on the spot, so the whole scan
 * is linear in the input.
 */
function readTag(xml: string, start: number): Tag {
  let i = start + 1;
  for (; i < xml.length; i += 1) {
    const ch = xml[i];
    if (ch === '"' || ch === "'") {
      const close = xml.indexOf(ch, i + 1);
      if (close === -1)
        return bad('malformed', 'An attribute value is not closed.');
      i = close;
    } else if (ch === '>') break;
  }
  if (i >= xml.length) return bad('malformed', 'A tag is not closed.');
  const inner = xml.slice(start + 1, i);
  const found = NAME.exec(inner);
  if (found === null) return bad('malformed', 'A tag has no name.');
  const attrs = inner.slice(found[0].length);
  return {
    end: i + 1,
    closing: found[1] === '/',
    name: (found[2] ?? '').toLowerCase(),
    attrs,
    selfClose: attrs.trimEnd().endsWith('/'),
  };
}

function toCount(value: string | undefined): number | undefined {
  return value !== undefined && /^\d{1,9}$/.test(value)
    ? Number(value)
    : undefined;
}

/**
 * Reads the flows of a JUnit XML report and the problems it states outside any flow.
 *
 * @remarks A small tolerant reader, not an XML parser: one pass, each construct (tag, comment, CDATA,
 * processing instruction) finds its terminator with a single `indexOf` from the current position and fails
 * `malformed` at once when it is absent, so the cost is linear in the input (cap 512 KB). A DOCTYPE or
 * entity declaration outside a comment or CDATA is refused outright: no entity expansion, so no XXE and no
 * billion laughs; only the five predefined and numeric references are decoded. Names and messages lose
 * control characters and are cut to 500 characters.
 * `suiteFailures` counts `failure`/`error` elements outside a testcase and `failures`/`errors` attributes
 * above zero on a testsuite. A leaf testsuite whose `tests` attribute differs from its testcase count, a
 * nested testcase, and any unclosed testcase or testsuite are refused.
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
    const { name, status, message, durationMs } = open;
    flows.push({
      name,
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
    if (suite === undefined) return;
    if (
      !suite.nested &&
      suite.declared !== undefined &&
      suite.declared !== suite.direct
    )
      bad(
        'inconsistent',
        `A testsuite declares ${suite.declared} tests but holds ${suite.direct}.`,
      );
  };
  const addText = (text: string): void => {
    if (child !== undefined && child.text.length < MAX_CHILD_TEXT)
      child.text += text;
  };
  for (;;) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) break;
    addText(decode(xml.slice(textFrom, lt)));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) bad('malformed', 'A comment is not closed.');
      pos = textFrom = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) bad('malformed', 'A CDATA section is not closed.');
      addText(xml.slice(lt + 9, end));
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
          if (tag.name === 'testsuite') closeSuite();
          continue;
        }
        const a = attrsOf(tag.attrs);
        if (
          (toCount(a.get('failures')) ?? 0) > 0 ||
          (toCount(a.get('errors')) ?? 0) > 0
        )
          suiteFailures += 1;
        if (tag.name === 'testsuite') {
          const parent = suites[suites.length - 1];
          if (parent !== undefined) parent.nested = true;
          suites.push({
            declared: toCount(a.get('tests')),
            direct: 0,
            nested: false,
          });
          if (tag.selfClose) closeSuite();
        }
      } else if (tag.name === 'testcase') {
        if (tag.closing) {
          settle();
          finish();
          continue;
        }
        if (open !== undefined)
          bad('malformed', 'A testcase is not closed before the next one.');
        const a = attrsOf(tag.attrs);
        const time = Number.parseFloat(a.get('time') ?? '');
        const top = suites[suites.length - 1];
        if (top !== undefined) top.direct += 1;
        open = {
          name: clean(a.get('name') ?? a.get('classname') ?? ''),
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
        if (tag.closing) {
          settle();
          continue;
        }
        settle();
        const a = attrsOf(tag.attrs);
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
