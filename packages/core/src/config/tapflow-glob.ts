/**
 * True when `name` matches the one-segment glob `pattern`, where `*` stands for any run of characters and every other
 * character stands for itself. Linear in `pattern.length * name.length` in the worst case: one backtrack point, no
 * regular expression, so a pattern from a repo cannot hang the run. Both strings should be NFC.
 *
 * @example globMatch('log*.yaml', 'login.yaml') // true
 */
export function globMatch(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p;
      mark = n;
      p += 1;
    } else if (p < pattern.length && pattern[p] === name[n]) {
      p += 1;
      n += 1;
    } else if (star >= 0) {
      p = star + 1;
      mark += 1;
      n = mark;
    } else return false;
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
}
