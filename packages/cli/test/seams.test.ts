import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../src/', import.meta.url);
const SEAMS = /\b(tapflowBin|runFlows|uploadBuild|skipTtyCheck)\b/;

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

  it('a consumer only reads a seam (deps.x, ?? x, an import) or passes the resolved binary on', () => {
    const left = files
      .filter((f) => f !== 'deps.ts')
      .flatMap((f) => {
        const text = code(f)
          .replace(/import\s[^;]*;/g, '')
          .replace(
            /\bdeps\.(tapflowBin|runFlows|uploadBuild|skipTtyCheck)\b/g,
            '',
          )
          .replace(/\?\?\s*(runFlows|uploadBuild)\b/g, '')
          .replace(/\btapflowBin:\s*o\.launcher\.bin\b/g, '');
        return [...text.matchAll(new RegExp(SEAMS, 'g'))].map(
          (m) => `${f}:${m[0]}`,
        );
      });
    expect(left).toEqual([]);
  });

  it('the rule catches shorthand and computed assignments', () => {
    const strip = (t: string): string[] =>
      [
        ...t
          .replace(/\bdeps\.(runFlows)\b/g, '')
          .matchAll(new RegExp(SEAMS, 'g')),
      ].map((m) => m[0]);
    expect(strip('const d = { uploadBuild };')).toEqual(['uploadBuild']);
    expect(strip("const d = { ['runFlows']: x };")).toEqual(['runFlows']);
    expect(strip('const s = deps.runFlows;')).toEqual([]);
  });

  it('index.ts hands over the store and the environment only', () => {
    expect(source('index.ts')).toContain(
      'runCli(argv, { openStore: openTrustStore, env: process.env })',
    );
  });
});
