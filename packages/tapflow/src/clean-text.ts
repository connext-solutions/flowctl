/** Options of {@link cleanText}. */
export type CleanOptions = {
  /** Keep line feeds and tabs (for multi-line output such as a process tail). */
  readonly keepLayout?: boolean;
  /** Keep U+200C and U+200D (zero-width non-joiner and joiner), which spell real text such as emoji sequences and Persian. */
  readonly keepJoiners?: boolean;
};

/** True for a character that {@link cleanText} removes: C0, DEL, C1, bidi, zero-width and separators. */
export function isInvisible(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2064) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * Removes everything from `text` that could forge or hide output: ANSI escape sequences, C0 controls
 * (including CR, LF and tab unless `keepLayout`), DEL, C1 controls, bidirectional overrides and isolates,
 * zero-width characters and the line and paragraph separators.
 *
 * @remarks One character-code loop, linear in the input, no regular expression. `redact` masks the raw text
 * before it cleans and again after, so control characters interleaved into a token cannot hide it.
 */
export function cleanText(text: string, options: CleanOptions = {}): string {
  const keep = options.keepLayout === true;
  const joiners = options.keepJoiners === true;
  let out = '';
  let from = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0x1b) {
      out += text.slice(from, i);
      i += 1;
      if (text.charCodeAt(i) === 0x5b) {
        i += 1;
        while (i < text.length) {
          const c = text.charCodeAt(i);
          i += 1;
          if (c >= 0x40 && c <= 0x7e) break;
        }
      }
      from = i;
    } else if (
      isInvisible(code) &&
      !(keep && (code === 0x0a || code === 0x09)) &&
      !(joiners && (code === 0x200c || code === 0x200d))
    ) {
      out += text.slice(from, i);
      i += 1;
      from = i;
    } else i += 1;
  }
  return out + text.slice(from);
}
