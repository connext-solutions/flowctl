/**
 * One character class for everything that can hide or fake text on a screen or in a log: control, format (zero-width,
 * bidi), private-use, unassigned and lone-surrogate code points, every space separator, line and paragraph separators,
 * default-ignorable code points (variation selectors, the combining grapheme joiner, tag characters), the braille
 * blank U+2800, the object replacement character U+FFFC and enclosing marks (U+20DD..U+20E4, U+A670..).
 *
 * @remarks `\p{Cn}` (unassigned) follows the Unicode version of the JavaScript engine: a character a newer Unicode
 *   assigns is escaped until the runtime knows it, which errs on the safe side.
 */
export const HIDDEN_CLASS =
  '[\\p{Cc}\\p{Cf}\\p{Co}\\p{Cn}\\p{Cs}\\p{Zs}\\p{Zl}\\p{Zp}\\p{Me}\\p{Default_Ignorable_Code_Point}\\u2800\\ufffc]';

/** {@link HIDDEN_CLASS}, or a run of three or more combining marks (zalgo text that grows over its neighbours). */
export const HIDDEN_PATTERN = `(?:${HIDDEN_CLASS}|\\p{Mn}{3,})`;

const HIDDEN = new RegExp(HIDDEN_PATTERN, 'u');

/** True when `text` holds a hidden character (see {@link HIDDEN_CLASS}); a plain space (U+0020) is allowed. */
export const hasHiddenChars = (text: string): boolean =>
  HIDDEN.test(text.replaceAll(' ', ''));

/** `text` with every hidden character of {@link HIDDEN_PATTERN} written `\\u{XXXX}`, the rest unchanged. */
export const escapeHidden = (text: string): string =>
  text.replace(new RegExp(HIDDEN_PATTERN, 'gu'), (c) =>
    c === ' ' ? c : escapeCodePoints(c),
  );

/** `text` with every code point written `\u{XXXX}`. */
export const escapeCodePoints = (text: string): string =>
  [...text]
    .map(
      (c) =>
        `\\u{${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}}`,
    )
    .join('');
