import { StringDecoder } from 'node:string_decoder';
import { cleanText } from './clean-text.js';
import { redact } from './relay.js';

/** Characters of each output stream kept for the caller. */
export const TAIL_CHARS = 16 * 1024;
const WINDOW_CHARS = TAIL_CHARS * 4;

/**
 * The last {@link TAIL_CHARS} characters of a child's output stream, cleaned and with the secret masked.
 *
 * @remarks Chunks are decoded with a `StringDecoder` (a multi-byte character split across chunks stays whole)
 * and cleaned as they arrive, which is linear in the chunk; the raw text is never exposed. Masking runs at
 * read time over a window four times the tail, so a token that straddles a chunk boundary is masked whole
 * before the tail is cut, and a million one-byte chunks cost no more than one large one. Each stream is masked
 * on its own: a token split between stdout and stderr is not reassembled (its first six or more characters
 * are masked, the rest is not).
 */
export class Tail {
  private text = '';
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly secret: string) {}

  push(chunk: Buffer | string): void {
    const piece = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    this.text += cleanText(piece, { keepLayout: true });
    if (this.text.length > WINDOW_CHARS * 2)
      this.text = this.text.slice(-WINDOW_CHARS);
  }

  end(): void {
    this.text += cleanText(this.decoder.end(), { keepLayout: true });
  }

  value(): string {
    return redact(this.text.slice(-WINDOW_CHARS), this.secret, {
      keepLayout: true,
    }).slice(-TAIL_CHARS);
  }
}
