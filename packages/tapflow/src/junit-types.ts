/** Largest JUnit report that is read or parsed, in bytes. */
export const MAX_JUNIT_BYTES = 512 * 1024;

/** Result of one Tapflow flow as the JUnit report states it. */
export type FlowStatus = 'passed' | 'failed' | 'error' | 'skipped';

/** One flow (one `testcase`) of a JUnit report. */
export type FlowResult = {
  readonly name: string;
  /** The `classname` attribute: Tapflow writes the flow file path as it was given on the command line. */
  readonly classname?: string;
  readonly status: FlowStatus;
  readonly message?: string;
  readonly durationMs?: number;
};

/** The flows of a report and the problems the report states outside any flow. */
export type JunitReport = {
  readonly flows: FlowResult[];
  readonly suiteFailures: number;
};

/** Why a JUnit report could not be read. */
export type JunitErrorKind =
  | 'too_large'
  | 'doctype'
  | 'malformed'
  | 'inconsistent'
  | 'no_testcases'
  | 'unreadable';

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

/** Throws a {@link JunitParseError}; typed `never` so callers can use it in expressions. */
export const bad = (kind: JunitErrorKind, message: string): never => {
  throw new JunitParseError(kind, message);
};
