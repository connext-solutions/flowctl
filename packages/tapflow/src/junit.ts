/** Largest JUnit report that is parsed, in bytes. */
export const MAX_JUNIT_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 500;

/** Result of one Tapflow flow as the JUnit report states it. */
export type FlowStatus = 'passed' | 'failed' | 'error' | 'skipped';

/** One flow (one `testcase`) of a JUnit report. */
export type FlowResult = {
  readonly name: string;
  readonly status: FlowStatus;
  readonly message?: string;
  readonly durationMs?: number;
};

/** Why a JUnit report could not be read. */
export type JunitErrorKind =
  | 'too_large'
  | 'doctype'
  | 'malformed'
  | 'no_testcases';

/** A JUnit report that is refused or unreadable. */
export class JunitParseError extends Error {
  override readonly name = 'JunitParseError';

  constructor(
    readonly kind: JunitErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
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
  // oxlint-disable-next-line no-control-regex -- report text must not carry control characters
  const plain = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return plain.length > MAX_TEXT ? `${plain.slice(0, MAX_TEXT)}...` : plain;
}

function attrsOf(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of source.matchAll(ATTR))
    found.set(m[1] ?? '', decode(m[2] ?? m[3] ?? ''));
  return found;
}

type Open = {
  name: string;
  status: FlowStatus;
  message: string;
  durationMs?: number;
};
type Child = { status: FlowStatus; message: string; textStart: number };

/**
 * Reads the per-flow results out of a JUnit XML report.
 *
 * @remarks A small tolerant reader, not an XML parser: it scans tags once, so its cost is linear in the
 * input. A document type declaration or an entity declaration is refused outright (no entity expansion, so
 * no XXE and no billion laughs); only the five predefined and numeric character references are decoded.
 * Names and messages are stripped of control characters and cut to 500 characters.
 * @throws {JunitParseError} `too_large`, `doctype`, `malformed` (an unclosed element) or `no_testcases`.
 */
export function parseJunit(xml: string): FlowResult[] {
  if (Buffer.byteLength(xml, 'utf8') > MAX_JUNIT_BYTES)
    throw new JunitParseError(
      'too_large',
      `The JUnit report is larger than ${MAX_JUNIT_BYTES} bytes.`,
    );
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml))
    throw new JunitParseError(
      'doctype',
      'The JUnit report declares a DOCTYPE or an entity; it is refused.',
    );
  const results: FlowResult[] = [];
  let open: Open | undefined;
  let child: Child | undefined;
  const finish = (): void => {
    if (open === undefined) return;
    const { name, status, message, durationMs } = open;
    results.push({
      name,
      status,
      ...(message === '' ? {} : { message }),
      ...(durationMs === undefined ? {} : { durationMs }),
    });
    open = undefined;
  };
  const settle = (end: number): void => {
    if (open === undefined || child === undefined) return;
    if (child.message === '')
      child.message = clean(
        decode(xml.slice(child.textStart, end)).split('\n')[0] ?? '',
      );
    if (RANK[child.status] >= RANK[open.status]) {
      open.status = child.status;
      open.message = child.message;
    }
    child = undefined;
  };
  for (const m of xml.matchAll(TOKEN)) {
    const [whole, cdata, closing, tag = '', rawAttrs = ''] = m;
    if (cdata !== undefined || tag === '') continue;
    const name = tag.toLowerCase();
    const selfClose = rawAttrs.trimEnd().endsWith('/');
    if (name === 'testcase') {
      if (closing === '/') {
        settle(m.index);
        finish();
        continue;
      }
      if (open !== undefined)
        throw new JunitParseError(
          'malformed',
          'A testcase is not closed before the next one.',
        );
      const attrs = attrsOf(rawAttrs);
      const time = Number.parseFloat(attrs.get('time') ?? '');
      open = {
        name: clean(attrs.get('name') ?? attrs.get('classname') ?? ''),
        status: 'passed',
        message: '',
        ...(Number.isFinite(time) && time >= 0
          ? { durationMs: Math.round(time * 1000) }
          : {}),
      };
      if (selfClose) finish();
      continue;
    }
    const status = CHILD_STATUS.get(name);
    if (status === undefined || open === undefined) continue;
    if (closing === '/') {
      settle(m.index);
      continue;
    }
    const attrs = attrsOf(rawAttrs);
    child = {
      status,
      message: clean(attrs.get('message') ?? attrs.get('type') ?? ''),
      textStart: m.index + whole.length,
    };
    if (selfClose) settle(m.index);
  }
  if (open !== undefined)
    throw new JunitParseError('malformed', 'The last testcase is not closed.');
  if (results.length === 0)
    throw new JunitParseError(
      'no_testcases',
      'The JUnit report has no testcase.',
    );
  return results;
}
