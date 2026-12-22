import { cleanText } from './clean-text.js';
import { TapflowRunError } from './errors.js';

/** One flow the run was asked to execute: a name, or the names it may be reported under. */
export type ExpectedFlow = string | readonly string[];

const LABEL_CHARS = 100;
/** Most expected entries, and most names per entry, that {@link missingFlows} accepts. */
export const MAX_EXPECTED = 256;
export const MAX_ALIASES = 16;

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
 * The search is iterative (an explicit stack), and entries are capped at {@link MAX_EXPECTED} and names per
 * entry at {@link MAX_ALIASES}.
 * @throws {TapflowRunError} `invalid_input` over a cap.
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
  const free = new Map<string, number[]>();
  for (const [name, slots] of slotsOf) free.set(name, [...slots]);
  const owner = new Map<number, number>();
  const freeOf = (names: readonly string[]): string | undefined =>
    names.find((name) => (free.get(name)?.length ?? 0) > 0);
  type Frame = { entry: number; name: number; slot: number; via: number };
  const place = (start: number): boolean => {
    const seen = new Set<number>();
    const stack: Frame[] = [{ entry: start, name: 0, slot: 0, via: -1 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) break;
      const names = entries[frame.entry] ?? [];
      const direct = freeOf(names);
      if (direct !== undefined) {
        frame.via = free.get(direct)?.pop() ?? -1;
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
