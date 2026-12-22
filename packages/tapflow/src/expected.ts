import { cleanText } from './clean-text.js';

/** One flow the run was asked to execute: a name, or the names it may be reported under. */
export type ExpectedFlow = string | readonly string[];

const LABEL_CHARS = 100;

const label = (names: readonly string[]): string => {
  const text = cleanText(names[0] ?? '?').trim();
  return text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS)}...` : text;
};

/**
 * Finds the expected flows that no passed testcase accounts for.
 *
 * @remarks Each passed testcase satisfies at most one expected entry, and each entry needs one testcase: this
 * is a bipartite matching (augmenting paths), so a list of alternative names never takes a testcase that
 * another entry needs, and two entries with the same name need two testcases. Names are compared exactly after
 * `trim` of the expected side (testcase names are never altered; see `parseJunitReport`).
 * @param passed The names of the testcases whose status is `passed`.
 * @returns A display label (cleaned, at most 100 characters) per unmatched entry.
 */
export function missingFlows(
  expected: readonly ExpectedFlow[],
  passed: readonly string[],
): string[] {
  const slotsOf = new Map<string, number[]>();
  passed.forEach((name, slot) => {
    const list = slotsOf.get(name);
    if (list === undefined) slotsOf.set(name, [slot]);
    else list.push(slot);
  });
  const entries = expected.map((entry) =>
    (typeof entry === 'string' ? [entry] : [...entry]).map((n) => n.trim()),
  );
  const owner = new Map<number, number>();
  const place = (entry: number, seen: Set<number>): boolean => {
    for (const alias of entries[entry] ?? [])
      for (const slot of slotsOf.get(alias) ?? []) {
        if (seen.has(slot)) continue;
        seen.add(slot);
        const holder = owner.get(slot);
        if (holder === undefined || place(holder, seen)) {
          owner.set(slot, entry);
          return true;
        }
      }
    return false;
  };
  const missing: string[] = [];
  entries.forEach((names, entry) => {
    if (!place(entry, new Set())) missing.push(label(names));
  });
  return missing;
}
