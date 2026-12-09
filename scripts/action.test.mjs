/**
 * The composite action must never expand an input inside a shell script: an input reaches `run:` only through
 * an `env:` mapping, so a value cannot become shell syntax.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const text = readFileSync(new URL('../action.yml', import.meta.url), 'utf8');
const lines = text.split('\n');

describe('action.yml', () => {
  it('uses an input only as an env mapping, a with value, or an output', () => {
    const allowed = [
      /^\s+[A-Z][A-Z0-9_]*: \$\{\{ inputs\.[a-z-]+ \}\}$/,
      /^\s+value: \$\{\{ steps\.[a-z-]+\.outputs\.[a-z-]+ \}\}$/,
    ];
    const offenders = lines.filter(
      (l) => l.includes('${{') && !allowed.some((re) => re.test(l)),
    );
    assert.deepEqual(offenders, []);
  });

  it('pins every third-party action to a commit', () => {
    const uses = lines.filter((l) => /^\s+- uses:/.test(l));
    for (const l of uses) assert.match(l, /@[0-9a-f]{40}\b/);
  });

  it('declares composite steps with an explicit shell', () => {
    const runs = lines.filter((l) => /^\s+run:/.test(l)).length;
    const shells = lines.filter((l) => /^\s+shell: bash$/.test(l)).length;
    assert.equal(shells, runs);
  });
});
