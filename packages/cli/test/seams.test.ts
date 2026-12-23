import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../src/', import.meta.url);
const SEAMS = /\b(tapflowBin|runFlows|uploadBuild|skipTtyCheck)\b/;
const ASSIGNED =
  /\b(tapflowBin|runFlows|uploadBuild|skipTtyCheck)\b\s*\??\s*[:=](?!=)/g;

/** The files that read a seam of `CliDeps`; `deps.ts` declares them. Nothing else may even name one. */
const CONSUMERS = [
  'deps.ts',
  'main.ts',
  'mobile-bin.ts',
  'mobile-run.ts',
  'mobile-upload.ts',
];

const files = readdirSync(SRC).filter((f) => f.endsWith('.ts'));
const source = (name: string): string =>
  readFileSync(new URL(name, SRC), 'utf8');
const code = (name: string): string =>
  source(name)
    .split('\n')
    .filter((l) => !/^\s*(\/?\*|\/\/)/.test(l))
    .join('\n');

describe('test seams of CliDeps are never set by the real CLI', () => {
  it('finds the source files', () => {
    expect(files).toContain('index.ts');
    expect(files).toContain('mobile-run.ts');
  });

  it.each(files.filter((f) => !CONSUMERS.includes(f)))(
    '%s does not name a seam',
    (file) => {
      expect(code(file)).not.toMatch(SEAMS);
    },
  );

  it('only deps.ts declares a seam, and no consumer assigns one', () => {
    const assigned = files
      .filter((f) => f !== 'deps.ts')
      .flatMap((f) =>
        [...code(f).matchAll(ASSIGNED)].map((m) => `${f}:${m[0]}`),
      );
    expect(assigned).toEqual(['mobile-run.ts:tapflowBin:']);
  });

  it('index.ts hands over the store and the environment only', () => {
    expect(source('index.ts')).toContain(
      'runCli(argv, { openStore: openTrustStore, env: process.env })',
    );
  });
});
