import { StringDecoder } from 'node:string_decoder';
import { redact } from './redact.js';

/** Characters of each output stream kept for the caller. */
export const TAIL_CHARS = 16 * 1024;
const WINDOW_CHARS = TAIL_CHARS * 4;
const MARKER = '\u2502 ';
const COMMAND_STARTS = [
  '::',
  '##',
  '---',
  '+++',
  '~~~',
  '^^^',
  'travis_fold:',
  'travis_time:',
];

/**
 * Prefixes every line that a CI system could read as a command with a visible marker.
 *
 * @remarks GitHub Actions workflow commands start a line with `::` (`::add-mask::`, `::stop-commands::`,
 * `::error::`), Azure Pipelines and TeamCity-style commands with `##` (`##[error]`, `##vso[`),
 * Buildkite fold and expand markers with `---`, `+++`, `~~~` and `^^^ +++`, Travis fold markers with `travis_fold:` and `travis_time:`. Carriage returns, NEL and
 * the line and paragraph separators count as line breaks. A line whose
 * first non-blank characters are one of these gets `"\u2502 "` in front, so printing it to a build log cannot
 * issue a command. Anything that prints a tail to a CI log must use this (the tails of {@link RunResult}
 * already do).
 */
export function neutralizeTail(text: string): string {
  return text
    .replace(/[\r\u0085\u2028\u2029]/g, '\n')
    .split('\n')
    .map((line) => {
      const head = line.trimStart();
      return COMMAND_STARTS.some((start) => head.startsWith(start))
        ? `${MARKER}${line}`
        : line;
    })
    .join('\n');
}

/**
 * The last {@link TAIL_CHARS} characters of a child's output stream, cleaned, with the secret masked and
 * workflow-command lines neutralised (see {@link neutralizeTail}).
 *
 * @remarks Chunks are decoded with a `StringDecoder` (a multi-byte character split across chunks stays whole)
 * and appended raw, so the secret is masked before any cleaning (see `redact`); the raw text is never
 * exposed. Masking runs at read time over a window four times the tail, so a token that straddles a chunk
 * boundary is masked whole before the tail is cut, and a million one-byte chunks cost no more than one large
 * one. Each stream is masked on its own: a token split between stdout and stderr is not reassembled (the
 * part in each stream is masked when it is at least 8 characters, or the first 6 of the token).
 */
export class Tail {
  private text = '';
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly secret: string) {}

  push(chunk: Buffer | string): void {
    this.text += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    if (this.text.length > WINDOW_CHARS * 2)
      this.text = this.text.slice(-WINDOW_CHARS);
  }

  end(): void {
    this.text += this.decoder.end();
  }

  value(): string {
    return neutralizeTail(
      redact(this.text.slice(-WINDOW_CHARS), this.secret, {
        keepLayout: true,
      }).slice(-TAIL_CHARS),
    );
  }
}
