import { StringDecoder } from 'node:string_decoder';
import { redact, redactTrailingPrefix } from './relay.js';

/** Characters of each output stream kept for the caller. */
export const TAIL_CHARS = 16 * 1024;

/**
 * The last {@link TAIL_CHARS} characters of a child's output stream with the secret masked.
 *
 * @remarks Chunks are decoded with a `StringDecoder`, so a multi-byte character split across chunks is kept
 * whole. The whole buffer is redacted after every chunk and only then trimmed, so a secret that straddles a
 * chunk boundary or the trim point is masked before any part of it can be cut off. A partial secret at the very
 * end of the output (the child died mid-token) is masked when the value is read.
 */
export class Tail {
  private text = '';
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly secret: string) {}

  push(chunk: Buffer | string): void {
    this.text += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    this.text = redact(this.text, this.secret);
    if (this.text.length > TAIL_CHARS * 2)
      this.text = this.text.slice(-TAIL_CHARS);
  }

  end(): void {
    this.text = redact(this.text + this.decoder.end(), this.secret);
  }

  value(): string {
    return redactTrailingPrefix(this.text.slice(-TAIL_CHARS), this.secret);
  }
}
