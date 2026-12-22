/**
 * One character class for everything that can hide or fake text on a screen or in a log: control, format (zero-width,
 * bidi), private-use, unassigned and lone-surrogate code points, every space separator, line and paragraph separators,
 * and default-ignorable code points (variation selectors, the combining grapheme joiner, tag characters). Used by
 * `displayText`, `terminalSafe` and `hasHiddenChars`, so they agree.
 */
export const HIDDEN_CLASS =
  '[\\p{Cc}\\p{Cf}\\p{Co}\\p{Cn}\\p{Cs}\\p{Zs}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}]';

const HIDDEN = new RegExp(HIDDEN_CLASS, 'u');

/** True when `text` holds a character of {@link HIDDEN_CLASS}; a plain space (U+0020) is allowed. */
export const hasHiddenChars = (text: string): boolean =>
  HIDDEN.test(text.replaceAll(' ', ''));
