import { cleanText } from './clean-text.js';
import { TapflowRunError } from './errors.js';

/** What an expected name is compared with: a testcase's `name` or `classname` (the default), or its `classname` only. */
export type MatchBy = 'name-or-classname' | 'classname';

/** One flow the run was asked to execute: a name, or the names it may be reported under. */
export type ExpectedFlow = string | readonly string[];

const LABEL_CHARS = 100;
/** Most expected entries, and most names per entry, that {@link missingFlows} accepts. */
export const MAX_EXPECTED = 256;
export const MAX_ALIASES = 16;

/** What {@link missingFlows} reads of a passed testcase: its `name` and its `classname`. */
export type PassedFlow = { readonly name: string; readonly classname?: string };

const label = (names: readonly string[]): string => {
  const chars = [...cleanText(names[0] ?? '?').trim()];
  return chars.length > LABEL_CHARS
    ? `${chars.slice(0, LABEL_CHARS).join('')}...`
    : chars.join('');
};

/**
 * Finds the expected flows that no passed testcase accounts for.
 *
 * @remarks Each passed testcase satisfies at most one expected entry, and each entry needs one testcase: this
 * is a bipartite matching (augmenting paths), so a list of alternative names never takes a testcase that
 * another entry needs, and two entries with the same name need two testcases. A name of an entry matches a
 * testcase when it equals the testcase's `name` or its `classname`, compared exactly after `trim` of the
 * expected side (testcase names are never altered; see `parseJunitReport`). With `by` set to `classname` only
 * the `classname` counts and a testcase without one matches nothing, so a testcase whose `name` is another
 * flow's path cannot stand in for that flow.
 * The search is iterative (an explicit stack), and entries are capped at {@link MAX_EXPECTED} and names per
 * entry at {@link MAX_ALIASES}.
 * @throws {TapflowRunError} `invalid_input` over a cap.
 * @param passed The testcases whose status is `passed`.
 * @param by What a name is compared with; the default is the `name` or the `classname`.
 * @returns A display label (cleaned, at most 100 characters) per unmatched entry.
 */
export function missingFlows(
  expected: readonly ExpectedFlow[],
  passed: readonly PassedFlow[],
  by: MatchBy = 'name-or-classname',
): string[] {
  const slotsOf = new Map<string, number[]>();
  passed.forEach((flow, slot) => {
    const keys =
      by === 'classname'
        ? flow.classname === undefined
          ? []
          : [flow.classname]
        : [flow.name, flow.classname ?? flow.name];
    for (const key of new Set(keys)) {
      const list = slotsOf.get(key);
      if (list === undefined) slotsOf.set(key, [slot]);
      else list.push(slot);
    }
  });
  if (expected.length > MAX_EXPECTED)
    throw new TapflowRunError(
      'invalid_input',
      `Give at most ${MAX_EXPECTED} expected flows.`,
    );
  if (
    expected.some(
      (entry) => typeof entry !== 'string' && entry.length > MAX_ALIASES,
    )
  )
    throw new TapflowRunError(
      'invalid_input',
      `Give at most ${MAX_ALIASES} names for one expected flow.`,
    );
  const entries = expected.map((entry) =>
    (typeof entry === 'string' ? [entry] : [...entry]).map((n) => n.trim()),
  );
  const owner = new Map<number, number>();
  const freeSlot = (names: readonly string[]): number | undefined => {
    for (const name of names)
      for (const slot of slotsOf.get(name) ?? [])
        if (!owner.has(slot)) return slot;
    return undefined;
  };
  type Frame = { entry: number; name: number; slot: number; via: number };
  const place = (start: number): boolean => {
    const seen = new Set<number>();
    const stack: Frame[] = [{ entry: start, name: 0, slot: 0, via: -1 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) break;
      const names = entries[frame.entry] ?? [];
      const direct = freeSlot(names);
      if (direct !== undefined) {
        frame.via = direct;
        for (const f of stack) owner.set(f.via, f.entry);
        return true;
      }
      let next: number | undefined;
      while (frame.name < names.length && next === undefined) {
        const slots = slotsOf.get(names[frame.name] ?? '') ?? [];
        const slot = slots[frame.slot];
        if (slot === undefined) {
          frame.name += 1;
          frame.slot = 0;
        } else {
          frame.slot += 1;
          if (!seen.has(slot)) next = slot;
        }
      }
      const holder = next === undefined ? undefined : owner.get(next);
      if (next === undefined || holder === undefined) stack.pop();
      else {
        seen.add(next);
        frame.via = next;
        stack.push({ entry: holder, name: 0, slot: 0, via: -1 });
      }
    }
    return false;
  };
  const missing: string[] = [];
  entries.forEach((names, entry) => {
    if (!place(entry)) missing.push(label(names));
  });
  return missing;
}
